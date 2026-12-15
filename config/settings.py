"""统一配置: 数据库连接、密钥、AI 模型路径等基础设施配置。
优先级: 环境变量 > settings_local.py > 本文件默认值
使用方法: 复制本文件一份改名为 settings_local.py, 把 DATABASE_URL 改成你自己的密码。
         settings_local.py 已被 .gitignore 忽略, 不会上传。
"""
import importlib.util
import os

# ---------- 先尝试加载 settings_local.py (本地密码, 不上传) ----------
_LOCAL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "settings_local.py")
_LOCAL = None
if os.path.exists(_LOCAL_PATH):
    _spec = importlib.util.spec_from_file_location("settings_local", _LOCAL_PATH)
    _LOCAL = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_LOCAL)


def _local(key, default):
    """取值工具: 本地有就用本地, 否则用默认值。"""
    if _LOCAL and hasattr(_LOCAL, key):
        return getattr(_LOCAL, key)
    return default


# ---- 数据库 ----
DATABASE_URL = os.getenv(
    "DATABASE_URL",
    _local(
        "DATABASE_URL",
        # TODO: 如果你没建 settings_local.py, 就把这里改成你自己的 MySQL 连接串
        # 格式: mysql+pymysql://用户名:密码@主机:端口/数据库名?charset=utf8mb4
        # 密码里如果有 @ : / # 等特殊字符需要 URL 编码 (例如 @ 写成 %40)
        "mysql+pymysql://root:你的密码@127.0.0.1:3306/elderly_care?charset=utf8mb4",
    ),
)

# ---- 安全(JWT) ----
SECRET_KEY = os.getenv("SECRET_KEY", _local("SECRET_KEY", "dev-secret-key-change-me"))
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 120

# ---- 存储路径 ----
STORAGE_PATH = os.getenv("STORAGE_PATH", _local("STORAGE_PATH", "static/screenshots"))

# ---- AI 相关 ----
AI_MODEL_PATH = os.getenv("AI_MODEL_PATH", _local("AI_MODEL_PATH", "model/best.pt"))
AI_INFERENCE_TIMEOUT = float(os.getenv("AI_INFERENCE_TIMEOUT", _local("AI_INFERENCE_TIMEOUT", "3.0")))
STATIC_SECONDS_THRESHOLD = int(os.getenv("STATIC_SECONDS_THRESHOLD", _local("STATIC_SECONDS_THRESHOLD", "120")))

# ---- 告警 ----
SOS_CANCEL_WINDOW = int(os.getenv("SOS_CANCEL_WINDOW", _local("SOS_CANCEL_WINDOW", "30")))

# ---- 定时任务 ----
MEDICINE_CHECK_INTERVAL_MINUTES = int(os.getenv("MEDICINE_CHECK_INTERVAL_MINUTES", _local("MEDICINE_CHECK_INTERVAL_MINUTES", "1")))

# 服药时间过了多少分钟还没人确认, 就自动补记一条"未服"记录(免得漏服完全无痕)。
# 和老人端弹窗节奏对齐: 闹钟式弹 3 遍(0/2/4 分钟, 每遍响 1 分钟), 最后一遍响完约半分钟关窗,
# 约 5 分钟仍没确认才登记未服
MEDICINE_UNTAKEN_GRACE_MINUTES = int(
    os.getenv("MEDICINE_UNTAKEN_GRACE_MINUTES", _local("MEDICINE_UNTAKEN_GRACE_MINUTES", "5"))
)

# ---- 设备在线 ----
DEVICE_HEARTBEAT_TIMEOUT = int(os.getenv("DEVICE_HEARTBEAT_TIMEOUT", _local("DEVICE_HEARTBEAT_TIMEOUT", "90")))

# 心跳超时置离线的判定阈值(秒): 设备每 10 秒心跳一次, 留 2 分钟容忍抖动/短暂断网
DEVICE_OFFLINE_TIMEOUT = int(
    os.getenv("DEVICE_OFFLINE_TIMEOUT", _local("DEVICE_OFFLINE_TIMEOUT", "120"))
)

# 定时任务开关: 测试/单次脚本里可以设 SCHEDULER_ENABLED=0 跳过 APScheduler
SCHEDULER_ENABLED = os.getenv("SCHEDULER_ENABLED", _local("SCHEDULER_ENABLED", "1")) != "0"

# ---- 媒体文件保留(定时清理) ----
# 跌倒截图和录像会一直累积(一个摄像头一天几段录像 + 偶发截图), 超过保留天数就删文件。
# 实时画面不走磁盘(见 domains/device/live.py), 所以这里只需要管 stream/ 和 videos/。
MEDIA_STREAM_RETENTION_DAYS = int(
    os.getenv("MEDIA_STREAM_RETENTION_DAYS", _local("MEDIA_STREAM_RETENTION_DAYS", "7"))
)
MEDIA_VIDEO_RETENTION_DAYS = int(
    os.getenv("MEDIA_VIDEO_RETENTION_DAYS", _local("MEDIA_VIDEO_RETENTION_DAYS", "3"))
)
# 清理任务多久跑一次(秒), 默认 1 小时; 设成 <=0 表示不挂定时清理
MEDIA_CLEANUP_INTERVAL_SECONDS = int(
    os.getenv("MEDIA_CLEANUP_INTERVAL_SECONDS", _local("MEDIA_CLEANUP_INTERVAL_SECONDS", "3600"))
)
