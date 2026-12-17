from datetime import date, datetime, timedelta

from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from fastapi import HTTPException
from .model import MedicinePlan
from models.medicine_record import MedicineRecord
from .schema import (MedicinePlanCreate, MedicinePlanUpdate, MedicinePlanSchema,
                    MedicineRecordCreate, MedicineRecordSchema)


def _plan_dict(item: MedicinePlan) -> dict:
    """用药计划 -> 响应字典(take_time 从 time 转回字符串)"""
    return {
        "id": item.id,
        "elder_id": item.elder_id,
        "medicine_name": item.medicine_name,
        "take_time": item.take_time.strftime("%H:%M:%S") if item.take_time else None,
        "cycle": item.cycle,
        "status": item.status
    }


def get_medicine_plan_page(db: Session, elder_id: int, page: int = 1, size: int = 10,
                          status: int | None = None):
    """按elder_id分页查询用药计划，可按启停状态筛选，权限隔离"""
    query = db.query(MedicinePlan).filter(MedicinePlan.elder_id == elder_id)
    if status is not None:
        query = query.filter(MedicinePlan.status == status)

    total = query.count()
    rows = (query.order_by(MedicinePlan.take_time.asc(), MedicinePlan.id.asc())
            .offset((page - 1) * size).limit(size).all())

    return {
        "total": total,
        "page": page,
        "size": size,
        "pages": (total + size - 1) // size,
        "items": [MedicinePlanSchema(**_plan_dict(item)) for item in rows]
    }


def get_medicine_stats(db: Session, elder_id: int, days: int = 7):
    """近 N 天按时服药率：按天聚合 medicine_record，没有记录的日期补 0。"""
    end_day = date.today()
    start_day = end_day - timedelta(days=days - 1)

    rows = db.query(MedicineRecord).filter(
        MedicineRecord.elder_id == elder_id,
        MedicineRecord.remind_date >= start_day,
        MedicineRecord.remind_date <= end_day
    ).all()

    bucket = {}
    for offset in range(days):
        day = start_day + timedelta(days=offset)
        bucket[day] = {"taken": 0, "untaken": 0}

    total = taken = untaken = 0
    for row in rows:
        day_stat = bucket.get(row.remind_date)
        if day_stat is None:      # 理论上不会出现, 兜底避免脏数据把统计带崩
            continue
        if row.take_result == "taken":
            day_stat["taken"] += 1
            taken += 1
        else:
            day_stat["untaken"] += 1
            untaken += 1
        total += 1

    daily = []
    for day in sorted(bucket):
        stat = bucket[day]
        day_total = stat["taken"] + stat["untaken"]
        daily.append({
            "date": day.strftime("%Y-%m-%d"),
            "taken": stat["taken"],
            "untaken": stat["untaken"],
            "total": day_total,
            "rate": round(stat["taken"] * 100 / day_total, 1) if day_total else 0.0
        })

    return {
        "elder_id": elder_id,
        "start_date": start_day.strftime("%Y-%m-%d"),
        "end_date": end_day.strftime("%Y-%m-%d"),
        "days": days,
        "total": total,
        "taken": taken,
        "untaken": untaken,
        "rate": round(taken * 100 / total, 1) if total else 0.0,
        "daily": daily
    }


def create_medicine_plan(db: Session, elder_id: int, plan_in: MedicinePlanCreate):
    """新增用药计划，自动绑定当前家属对应的elder_id"""
    from datetime import time
    hh, mm, ss = map(int, plan_in.take_time.split(":"))
    take_time_obj = time(hour=hh, minute=mm, second=ss)

    db_plan = MedicinePlan(
        elder_id=elder_id,
        medicine_name=plan_in.medicine_name,
        take_time=take_time_obj,
        cycle=plan_in.cycle
    )
    db.add(db_plan)
    db.commit()
    db.refresh(db_plan)

    d = {
        "id": db_plan.id,
        "elder_id": db_plan.elder_id,
        "medicine_name": db_plan.medicine_name,
        "take_time": db_plan.take_time.strftime("%H:%M:%S") if db_plan.take_time else None,
        "cycle": db_plan.cycle,
        "status": db_plan.status
    }
    return MedicinePlanSchema(**d)


def update_medicine_plan(db: Session, plan_id: int, plan_in: MedicinePlanUpdate, elder_id: int):
    """编辑用药计划，校验归属权限"""
    plan = db.query(MedicinePlan).filter(MedicinePlan.id == plan_id).first()
    if not plan:
        raise HTTPException(status_code=404, detail="用药计划不存在")
    if plan.elder_id != elder_id:
        raise HTTPException(status_code=403, detail="无权限操作该计划")

    from datetime import time
    hh, mm, ss = map(int, plan_in.take_time.split(":"))
    take_time_obj = time(hour=hh, minute=mm, second=ss)

    plan.medicine_name = plan_in.medicine_name
    plan.take_time = take_time_obj
    plan.cycle = plan_in.cycle
    plan.status = plan_in.status
    db.commit()
    db.refresh(plan)

    d = {
        "id": plan.id,
        "elder_id": plan.elder_id,
        "medicine_name": plan.medicine_name,
        "take_time": plan.take_time.strftime("%H:%M:%S") if plan.take_time else None,
        "cycle": plan.cycle,
        "status": plan.status
    }
    return MedicinePlanSchema(**d)


def delete_medicine_plan(db: Session, plan_id: int, elder_id: int):
    """删除用药计划，校验归属权限"""
    plan = db.query(MedicinePlan).filter(MedicinePlan.id == plan_id).first()
    if not plan:
        raise HTTPException(status_code=404, detail="用药计划不存在")
    if plan.elder_id != elder_id:
        raise HTTPException(status_code=403, detail="无权限操作该计划")

    # 逻辑外键：先删该计划下的服药记录，再删计划（顺序反了会留脏数据）
    db.query(MedicineRecord).filter(MedicineRecord.plan_id == plan_id).delete()
    db.delete(plan)
    db.commit()


def create_medicine_record(db: Session, record_in: MedicineRecordCreate, elder_id: int):
    """老人确认服药：插 medicine_record（plan_id + 今天 + taken/untaken）

    已有一条"未服"记录时允许补确认为"已服"(升级而不是报错):
    定时任务会在超时未确认时自动补记 untaken(infrastructure/scheduler/task.py),
    老人晚点才吃药再点"已吃药"不应该被"今天已确认过"挡住。
    """
    plan = db.query(MedicinePlan).filter(MedicinePlan.id == record_in.plan_id).first()
    if not plan:
        raise HTTPException(status_code=404, detail="用药计划不存在")
    if plan.elder_id != elder_id:
        raise HTTPException(status_code=403, detail="无权限操作该计划")

    today = date.today()
    existing = (
        db.query(MedicineRecord)
        .filter(MedicineRecord.plan_id == record_in.plan_id)
        .filter(MedicineRecord.remind_date == today)
        .first()
    )
    if existing is not None:
        if existing.take_result == "untaken" and record_in.take_result == "taken":
            existing.take_result = "taken"
            existing.record_time = datetime.now()
            db.commit()
            db.refresh(existing)
            item = existing
        else:
            raise HTTPException(status_code=400, detail="今天已确认过该服药计划")
    else:
        item = MedicineRecord(
            plan_id=record_in.plan_id,
            elder_id=elder_id,
            remind_date=today,
            take_result=record_in.take_result
        )
        db.add(item)
        try:
            db.commit()
        except IntegrityError:
            # 唯一索引 uk_plan_date 挡住重复确认
            db.rollback()
            raise HTTPException(status_code=400, detail="今天已确认过该服药计划")
        db.refresh(item)

    d = {
        "id": item.id,
        "plan_id": item.plan_id,
        "elder_id": item.elder_id,
        "remind_date": item.remind_date.strftime("%Y-%m-%d") if item.remind_date else None,
        "take_result": item.take_result,
        "record_time": item.record_time.strftime("%Y-%m-%d %H:%M:%S") if item.record_time else None
    }
    return MedicineRecordSchema(**d)


def delete_medicine_record(db: Session, record_id: int, elder_id: int) -> None:
    """删除一条服药记录(纠错用)。

    只能删自己名下老人的记录; 删除后按时服药率会重新计算。
    """
    item = (
        db.query(MedicineRecord)
        .filter(MedicineRecord.id == record_id, MedicineRecord.elder_id == elder_id)
        .first()
    )
    if item is None:
        raise HTTPException(status_code=404, detail="服药记录不存在或不属于当前老人")
    db.delete(item)
    db.commit()


def update_medicine_record(db: Session, record_id: int, elder_id: int, take_result: str):
    """按记录 id 修改一条服药记录的状态(已服/未服)。

    与 create_medicine_record 的区别: 那个只处理"今天 + plan_id",
    历史日期的未服记录只能按记录 id 改, 家属端"标记为已服"就走这里。

    记录归属必须校验(elder_id 不匹配一律 404), 改状态的同时把 record_time
    更新为本次操作时间, 表示这是事后补记的时刻。
    """
    item = (
        db.query(MedicineRecord)
        .filter(MedicineRecord.id == record_id, MedicineRecord.elder_id == elder_id)
        .first()
    )
    if item is None:
        raise HTTPException(status_code=404, detail="服药记录不存在或不属于当前老人")

    item.take_result = take_result
    item.record_time = datetime.now()
    db.commit()
    db.refresh(item)

    d = {
        "id": item.id,
        "plan_id": item.plan_id,
        "elder_id": item.elder_id,
        "remind_date": item.remind_date.strftime("%Y-%m-%d") if item.remind_date else None,
        "take_result": item.take_result,
        "record_time": item.record_time.strftime("%Y-%m-%d %H:%M:%S") if item.record_time else None
    }
    return MedicineRecordSchema(**d)


def get_medicine_record_page(db: Session, elder_id: int, page: int = 1, size: int = 20,
                             start_date: date | None = None,
                             end_date: date | None = None):
    """按 elder_id 分页查询服药记录，可按 remind_date 日期区间筛选，权限隔离"""
    query = db.query(MedicineRecord).filter(MedicineRecord.elder_id == elder_id)
    if start_date is not None:
        query = query.filter(MedicineRecord.remind_date >= start_date)
    if end_date is not None:
        query = query.filter(MedicineRecord.remind_date <= end_date)

    total = query.count()
    rows = (query.order_by(MedicineRecord.remind_date.desc(), MedicineRecord.id.desc())
            .offset((page - 1) * size).limit(size).all())

    items = []
    for item in rows:
        d = {
            "id": item.id,
            "plan_id": item.plan_id,
            "elder_id": item.elder_id,
            "remind_date": item.remind_date.strftime("%Y-%m-%d") if item.remind_date else None,
            "take_result": item.take_result,
            "record_time": item.record_time.strftime("%Y-%m-%d %H:%M:%S") if item.record_time else None
        }
        items.append(MedicineRecordSchema(**d))

    return {
        "total": total,
        "page": page,
        "size": size,
        "pages": (total + size - 1) // size,
        "items": items
    }
