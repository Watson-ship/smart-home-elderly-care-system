"""用药接口。
- POST   /api/medicine/plans          家属新增用药计划
- PUT    /api/medicine/plans/{id}     家属编辑用药计划
- DELETE /api/medicine/plans/{id}     家属删除用药计划（先删该计划的服药记录）
- GET    /api/medicine/plans          查看用药计划列表（分页 + 状态筛选）
- POST   /api/medicine/record         老人确认已服/未服
- PUT    /api/medicine/record/{id}    修改某条服药记录状态(历史日期也可改成已服)
- DELETE /api/medicine/record/{id}    删除服药记录
- GET    /api/medicine/record         查看服药记录（分页 + 日期区间筛选）
- GET    /api/medicine/records/stats  近 N 天按时服药率统计
"""
from datetime import date, datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from db.session import get_db, get_current_user
from models import MedicinePlan, MedicineRecord
from schemas.common_schema import BaseResp, ok
from .service import (get_medicine_plan_page, create_medicine_plan, update_medicine_plan,
                      delete_medicine_plan, create_medicine_record, delete_medicine_record,
                      update_medicine_record, get_medicine_record_page, get_medicine_stats)
from .schema import (MedicinePlanSchema, MedicinePlanCreate, MedicinePlanUpdate, MedicineRecordCreate,
                     MedicineRecordUpdate, MedicineRecordSchema, MedicinePlanPage, MedicineRecordPage,
                     MedicineStatsResp)

router = APIRouter(prefix="/api/medicine", tags=["用药"])


@router.get("/plans", response_model=BaseResp[MedicinePlanPage], summary="查看用药计划列表(分页/筛选)")
def get_plan_list(
    page: int = Query(1, ge=1, description="页码, 从 1 开始"),
    size: int = Query(10, ge=1, le=100, description="每页条数, 最大 100"),
    status: int | None = Query(None, ge=0, le=1, description="0只看停用, 1只看启用, 不传看全部"),
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user)
):
    # 家属、老人本人都可以查看对应老人的用药计划
    if current_user.role not in ("family", "elder"):
        raise HTTPException(status_code=403, detail="仅家属或老人本人可查看用药计划")
    if not current_user.elder_id:
        raise HTTPException(status_code=400, detail="当前账号未绑定老人，无法查询用药计划")
    elder_id = current_user.elder_id
    data = get_medicine_plan_page(db, elder_id, page=page, size=size, status=status)
    return ok(data=data)


@router.post("/plans", response_model=BaseResp[MedicinePlanSchema], summary="家属新增用药计划")
def create_plan(
    plan_in: MedicinePlanCreate,
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user)
):
    # 仅家属角色允许新增用药计划
    if current_user.role != "family":
        raise HTTPException(status_code=403, detail="仅家属角色可以新增用药计划")
    if not current_user.elder_id:
        raise HTTPException(status_code=400, detail="该家属账号还未绑定老人，无法新增用药计划")
    elder_id = current_user.elder_id
    data = create_medicine_plan(db, elder_id, plan_in)
    return ok(data=data)


@router.put("/plans/{plan_id}", response_model=BaseResp[MedicinePlanSchema], summary="家属编辑用药计划")
def update_plan(
    plan_id: int,
    plan_in: MedicinePlanUpdate,
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user)
):
    if current_user.role != "family":
        raise HTTPException(status_code=403, detail="仅家属角色可以编辑用药计划")
    if not current_user.elder_id:
        raise HTTPException(status_code=400, detail="该家属账号还未绑定老人，无法编辑用药计划")
    elder_id = current_user.elder_id
    data = update_medicine_plan(db, plan_id, plan_in, elder_id)
    return ok(data=data)


@router.delete("/plans/{plan_id}", response_model=BaseResp, summary="家属删除用药计划")
def delete_plan(
    plan_id: int,
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user)
):
    if current_user.role != "family":
        raise HTTPException(status_code=403, detail="仅家属角色可以删除用药计划")
    if not current_user.elder_id:
        raise HTTPException(status_code=400, detail="该家属账号还未绑定老人，无法删除用药计划")
    elder_id = current_user.elder_id
    delete_medicine_plan(db, plan_id, elder_id)
    return ok()


@router.post("/record", response_model=BaseResp[MedicineRecordSchema], summary="确认已服/未服(老人本人或家属)")
def create_record(
    record_in: MedicineRecordCreate,
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user)
):
    # 老人本人可以确认；家属也可以替老人补登记(未服 -> 已服)，只能操作自己绑定的老人
    if current_user.role not in ("elder", "family"):
        raise HTTPException(status_code=403, detail="仅老人本人或家属可以确认服药")
    if not current_user.elder_id:
        raise HTTPException(status_code=400, detail="当前账号未绑定老人，无法确认服药")
    elder_id = current_user.elder_id
    data = create_medicine_record(db, record_in, elder_id)
    return ok(data=data)


@router.delete("/record/{record_id}", response_model=BaseResp, summary="删除服药记录(纠错)")
def delete_record(
    record_id: int,
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user)
):
    # 老人本人或家属都可以删错记的记录, 只能删自己绑定老人的
    if current_user.role not in ("elder", "family"):
        raise HTTPException(status_code=403, detail="仅老人本人或家属可以删除服药记录")
    if not current_user.elder_id:
        raise HTTPException(status_code=400, detail="当前账号未绑定老人，无法删除服药记录")
    delete_medicine_record(db, record_id, current_user.elder_id)
    return ok(msg="已删除")


@router.put("/record/{record_id}", response_model=BaseResp[MedicineRecordSchema],
            summary="修改服药记录状态(未服 -> 已服, 支持历史日期)")
def update_record(
    record_id: int,
    record_in: MedicineRecordUpdate,
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user)
):
    """按记录 id 改状态, 不受"今天"限制。

    POST /record 只认 plan_id + 今天, 所以历史日期的未服记录用它是改不了的,
    这里专门补这个缺口(家属端"标记为已服"按钮走这里)。
    """
    if current_user.role not in ("elder", "family"):
        raise HTTPException(status_code=403, detail="仅老人本人或家属可以修改服药记录")
    if not current_user.elder_id:
        raise HTTPException(status_code=400, detail="当前账号未绑定老人，无法修改服药记录")
    data = update_medicine_record(db, record_id, current_user.elder_id, record_in.take_result)
    return ok(data=data, msg="已更新")


@router.post(
    "/dev/simulate-untaken",
    response_model=BaseResp[MedicineRecordSchema],
    summary="[演示] 立即生成一条今天的未服记录",
)
def simulate_untaken(
    plan_id: int | None = Query(None, description="指定计划 id; 不传则自动挑一个已到点的启用计划"),
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user)
):
    """验收/演示用: 不用等定时任务, 立刻写一条今天的"未服"记录, 家属端马上能看到。

    为什么需要它: 用药提醒的"测试提醒效果"只是前端弹窗演示(假计划), 不会写库;
    真实计划又受"同一计划同一天只能有一条记录"约束, 测过一次当天就测不了第二次。

    规则(防止把真实数据改坏):
        - 只允许老人本人调用, 只能操作自己名下的计划;
        - 今天该计划已经记为"已服"时直接拒绝, 不会把已服改回未服;
        - 今天已有"未服"记录时先删掉再重建, 方便反复演示。
    """
    if current_user.role != "elder":
        raise HTTPException(status_code=403, detail="仅老人本人可以模拟")
    if not current_user.elder_id:
        raise HTTPException(status_code=400, detail="当前账号未绑定老人")

    elder_id = current_user.elder_id
    query = db.query(MedicinePlan).filter(
        MedicinePlan.elder_id == elder_id,
        MedicinePlan.status == 1,
    )
    if plan_id is not None:
        plan = query.filter(MedicinePlan.id == plan_id).first()
        if plan is None:
            raise HTTPException(status_code=404, detail="该计划不存在或不属于当前老人")
    else:
        plans = query.order_by(MedicinePlan.take_time).all()
        if not plans:
            raise HTTPException(status_code=404, detail="没有启用的用药计划")
        now_t = datetime.now().time()
        plan = next((p for p in plans if p.take_time and p.take_time <= now_t), plans[0])

    today = date.today()
    existing = (
        db.query(MedicineRecord)
        .filter(MedicineRecord.plan_id == plan.id)
        .filter(MedicineRecord.remind_date == today)
        .first()
    )
    if existing is not None:
        if existing.take_result == "taken":
            raise HTTPException(status_code=400, detail="该计划今天已记录为已服, 请换个计划或明天再测")
        db.delete(existing)
        db.flush()

    item = MedicineRecord(
        plan_id=plan.id,
        elder_id=elder_id,
        remind_date=today,
        take_result="untaken",
        record_time=datetime.now(),
    )
    db.add(item)
    db.commit()
    db.refresh(item)

    data = MedicineRecordSchema(
        id=item.id,
        plan_id=item.plan_id,
        elder_id=item.elder_id,
        remind_date=item.remind_date.strftime("%Y-%m-%d") if item.remind_date else None,
        take_result=item.take_result,
        record_time=item.record_time.strftime("%Y-%m-%d %H:%M:%S") if item.record_time else None,
    )
    return ok(data=data, msg=f"已写入未服记录: {plan.medicine_name}")


@router.get("/record", response_model=BaseResp[MedicineRecordPage], summary="查看服药记录(分页/日期区间)")
def get_record_list(
    page: int = Query(1, ge=1, description="页码, 从 1 开始"),
    size: int = Query(20, ge=1, le=100, description="每页条数, 最大 100"),
    start_date: date | None = Query(None, description="起始日期 YYYY-MM-DD, 不传不限"),
    end_date: date | None = Query(None, description="结束日期 YYYY-MM-DD, 不传不限"),
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user)
):
    # 家属、老人本人都可以查看对应老人的服药记录
    if current_user.role not in ("family", "elder"):
        raise HTTPException(status_code=403, detail="仅家属或老人本人可查看服药记录")
    if not current_user.elder_id:
        raise HTTPException(status_code=400, detail="当前账号未绑定老人，无法查询服药记录")
    if start_date and end_date and start_date > end_date:
        raise HTTPException(status_code=400, detail="起始日期不能晚于结束日期")

    elder_id = current_user.elder_id
    data = get_medicine_record_page(db, elder_id, page=page, size=size,
                                    start_date=start_date, end_date=end_date)
    return ok(data=data)


@router.get("/records/stats", response_model=BaseResp[MedicineStatsResp], summary="近N天按时服药率统计")
def get_records_stats(
    days: int = Query(7, ge=1, le=90, description="统计天数, 默认近 7 天"),
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user)
):
    """家属首页图表用：按天聚合服药确认记录，返回整体服药率 + 每天明细。

    没有确认记录的日期也会返回(数值为 0)，前端画折线图不用自己补轴。
    """
    if current_user.role not in ("family", "elder"):
        raise HTTPException(status_code=403, detail="仅家属或老人本人可查看服药统计")
    if not current_user.elder_id:
        raise HTTPException(status_code=400, detail="当前账号未绑定老人，无法查询服药统计")
    elder_id = current_user.elder_id
    data = get_medicine_stats(db, elder_id, days=days)
    return ok(data=data)
