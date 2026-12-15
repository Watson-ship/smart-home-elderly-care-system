"""实时帧的在线跌倒检测 —— 把 AI 接进网页推流链路。

为什么要这一层:
    网页推流页(static/device/camera.html)只负责采帧, 浏览器里跑不了 AI;
    之前的跌倒判定只存在于 tools/camera_client.py(Python 客户端)和离线 /detect,
    于是"实时视频"和"跌倒告警"是两条完全断开的线 —— 网页推流的画面永远不会产生告警。
    这里把链路接成: POST /api/device/frame -> submit_frame() -> 单线程推理队列
        -> FallMonitor(稀疏帧参数) -> 确认跌倒 -> save_fall_screenshot()
        -> 截图落盘 + alert + 工单 + 通知(和摄像端/离线检测完全同一条业务链)。

为什么参数和离线检测不一样(关键):
    /detect 是 25fps 的整段视频, 每 3 秒窗口能塞 75 帧;
    实时推流 1~2 秒才来一帧, 按 fallwatch/config.py 的默认值(3 秒窗口要 3 个跌倒帧、
    轨迹 2 秒不续帧就判死)在实时链路上**永远不可能触发**。
    所以这里用一套稀疏帧参数: 窗口放到 20 秒、2 个跌倒帧即达标、轨迹 8 秒不续帧才算断。

为什么单线程队列:
    模型推理是重活, 多台设备同时推帧时串行处理(和 service.py 的后台检测队列同思路);
    实时链路宁可丢帧也不能积压 —— 队列满就丢, 推流接口不受推理速度影响。

线程模型:
    submit_frame 由 FastAPI 工作线程调用, _worker 是常驻推理线程,
    _monitors(每台设备一个 FallMonitor)两边都碰, 用 _lock 保护。
"""
import queue
import threading
import time

# 实时链路的判定参数(稀疏帧调法)。业务链路(截图/告警/工单)与离线检测一致。
LIVE_FALL_PARAMS = dict(
    conf_min=0.45,
    window_sec=20.0,          # 稀疏帧: 20 秒窗口才装得下够多观测
    fall_frames_min=2,        # 2 秒一帧时, 2 个跌倒帧 = 已持续 2~4 秒倒地
    require_transition=True,  # 仍要求"由站到倒", 抑制静止物误报
    debounce_frames=2,
    cooldown_sec=20.0,
    per_track_cooldown_sec=20.0,
    per_track_reset_frames=3,
    track_ttl_sec=8.0,        # 允许连续漏检 2~3 帧还保持同一条轨迹
    track_min_hits=2,
    disable_scene_cut=True,   # 固定机位, 亮度抖动不该清空状态
)

# 推理队列容量: 满了就丢帧(实时链路不能积压)
FRAME_QUEUE_SIZE = 20

# 这么久没有新帧就把该设备的判定器丢掉, 释放内存
MONITOR_IDLE_EVICT_SEC = 300.0

_queue: "queue.Queue[tuple[str, bytes, float]]" = queue.Queue(maxsize=FRAME_QUEUE_SIZE)
_monitors: dict[str, tuple] = {}  # device_sn -> (FallMonitor, 最近使用 monotonic 时间)
_lock = threading.Lock()
_worker_thread: threading.Thread | None = None


def _new_monitor():
    """创建一台设备的判定器(模型是进程内单例, 第二次起只是套状态机, 很快)。"""
    from infrastructure.ai.inference import FallMonitor

    return FallMonitor(**LIVE_FALL_PARAMS)


def submit_frame(device_sn: str, jpeg: bytes) -> bool:
    """设备推来一帧, 排进检测队列。返回是否入队(队列满返回 False, 该帧跳过检测)。

    不阻塞推流响应: /frame 接口调完这里立刻就返回, 推理在后台线程做。
    """
    global _worker_thread

    with _lock:
        if _worker_thread is None or not _worker_thread.is_alive():
            _worker_thread = threading.Thread(
                target=_worker, name="live-fall-detect", daemon=True
            )
            _worker_thread.start()

    try:
        _queue.put_nowait((device_sn, jpeg, time.monotonic()))
        return True
    except queue.Full:
        return False


def _get_monitor(device_sn: str):
    """取该设备的判定器, 没有就建一个(顺便清掉长期不推流的设备)。"""
    now = time.monotonic()
    with _lock:
        item = _monitors.get(device_sn)
        if item is not None:
            monitor, _ = item
            _monitors[device_sn] = (monitor, now)
            return monitor

        dead = [
            sn for sn, (_, ts) in _monitors.items()
            if now - ts > MONITOR_IDLE_EVICT_SEC
        ]
        for sn in dead:
            _monitors.pop(sn, None)

    monitor = _new_monitor()
    with _lock:
        _monitors[device_sn] = (monitor, time.monotonic())
    return monitor


def _worker() -> None:
    """队列消费者: 解码 -> 判定 -> 跌倒就截图生成告警。

    后台线程没有请求的 session, 每次告警自己开一个数据库会话(同 _detect_worker);
    任何异常都只打印, 不能让推理线程死掉。
    """
    import cv2
    import numpy as np

    from db import session as dbs
    from domains.device import service

    while True:
        device_sn, jpeg, t = _queue.get()
        try:
            buf = np.frombuffer(jpeg, dtype=np.uint8)
            frame = cv2.imdecode(buf, cv2.IMREAD_COLOR)
            if frame is None:
                continue

            monitor = _get_monitor(device_sn)
            result = monitor.process(frame, t)

            for event in result.events:
                jpg = service._encode_frame_with_boxes(
                    frame, result.detections, monitor.detector
                )
                if jpg is None:
                    continue
                session = dbs.SessionLocal()
                try:
                    saved, alert = service.save_fall_screenshot(
                        session, device_sn, jpg, ".jpg", name_tag=f"live-{event.event_id}"
                    )
                    if alert is not None:
                        print(
                            f"[实时检测] device={device_sn} 跌倒 conf={event.conf:.2f} "
                            f"-> {saved.as_posix()} (alert_id={alert.id})",
                            flush=True,
                        )
                    else:
                        print(
                            f"[实时检测] device={device_sn} 跌倒 conf={event.conf:.2f} "
                            f"-> {saved.as_posix()} (设备未绑定老人, 未生成告警)",
                            flush=True,
                        )
                except Exception as exc:  # noqa: BLE001 一次告警失败不能搞崩推理线程
                    print(f"[实时检测] device={device_sn} 生成告警失败: {exc}", flush=True)
                finally:
                    session.close()
        except Exception as exc:  # noqa: BLE001
            print(f"[实时检测] device={device_sn} 帧处理失败: {exc}", flush=True)
        finally:
            _queue.task_done()
