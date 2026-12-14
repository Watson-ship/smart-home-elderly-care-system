from datetime import datetime

from fastapi import HTTPException
from sqlalchemy.orm import Session

from models import Alert, WorkOrder


def get_order_list(db: Session, status: str | None = None):
    query = db.query(WorkOrder)
    if status:
        query = query.filter(WorkOrder.order_status == status)
    return query.order_by(WorkOrder.id.desc()).all()


def assign_order(db: Session, order_id: int, handler_id: int):
    order = db.query(WorkOrder).filter(WorkOrder.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="工单不存在")

    order.handler_id = handler_id
    order.order_status = "processing"
    if hasattr(order, "assign_time"):
        order.assign_time = datetime.now()

    db.commit()
    db.refresh(order)
    return order


def handle_order(db: Session, order_id: int, handle_content: str,
                 handler_id: int | None = None,
                 handle_time: datetime | None = None):
    order = db.query(WorkOrder).filter(WorkOrder.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="工单不存在")

    if handler_id is not None:
        order.handler_id = handler_id

    order.handle_content = handle_content

    use_time = handle_time or datetime.now()

    # 同步处置人、处置时间到关联告警，家属端才能显示
    if order.alert_id:
        alert = db.query(Alert).filter(Alert.id == order.alert_id).first()
        if alert:
            if handler_id is not None:
                alert.handled_by = handler_id
            elif order.handler_id is not None:
                alert.handled_by = order.handler_id
            alert.handle_time = use_time

    db.commit()
    db.refresh(order)
    return order


def archive_order(db: Session, order_id: int):
    order = db.query(WorkOrder).filter(WorkOrder.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="工单不存在")

    now = datetime.now()
    order.order_status = "archived"
    if hasattr(order, "archive_time"):
        order.archive_time = now

    if order.alert_id:
        alert = db.query(Alert).filter(Alert.id == order.alert_id).first()
        if alert:
            alert.is_handled = 1

            if order.handler_id is not None:
                alert.handled_by = order.handler_id

            # 不覆盖社康端手动编辑的处置时间
            if alert.handle_time is None:
                alert.handle_time = now

    db.commit()
    db.refresh(order)
    return order


def delete_order(db: Session, order_id: int):
    order = db.query(WorkOrder).filter(WorkOrder.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="工单不存在")

    db.delete(order)
    db.commit()
    return True