"""家属端专用的老人绑定接口。

Owner: Person B (阶段四 家属端)

为什么需要:
    家属端「绑定管理」里通过老人账号密码验证后绑定老人, 这个绑定关系之前只存在浏览器
    localStorage, 退出登录就丢了, 下次登录要重新验证。这里把绑定关系写进
    user 表自带的 elder_id 字段(一个家属账号绑定一位老人), 登录后可直接恢复。

接口:
    GET    /api/family/elder   查看当前家属已绑定的老人(未绑定返回 elder_id=null)
    POST   /api/family/elder   输入老人账号密码验证并绑定(同时返回老人 token 供设备接口用)
    DELETE /api/family/elder   解除绑定(user.elder_id 置空)
"""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from db.session import get_current_user, get_db
from domains.auth import service as auth_service
from models import Elder, User
from schemas.common_schema import BaseResp, ok

router = APIRouter(prefix="/api/family", tags=["家属端"])


class BindElderReq(BaseModel):
    """绑定老人时的请求体: 老人账号 + 老人密码。"""
    elder_username: str = Field(min_length=1, max_length=50, description="老人登录账号")
    elder_password: str = Field(min_length=1, max_length=64, description="老人登录密码")


def _bound_payload(db: Session, user: User) -> dict:
    """把 user.elder_id 展开成前端要展示的信息(老人姓名 + 对应的老人账号)。"""
    if not user.elder_id:
        return {"elder_id": None, "elder_username": None, "elder_name": None}

    elder = db.get(Elder, user.elder_id)
    if elder is None:
        return {"elder_id": None, "elder_username": None, "elder_name": None}

    elder_user = (
        db.query(User)
        .filter(User.role == "elder", User.elder_id == elder.id)
        .order_by(User.id.asc())
        .first()
    )
    return {
        "elder_id": elder.id,
        "elder_username": elder_user.username if elder_user else None,
        "elder_name": elder.elder_name,
    }


def _require_family(current_user: User) -> User:
    """只有家属账号能绑定/解绑老人。"""
    if current_user.role != "family":
        raise HTTPException(status_code=403, detail="仅家属账号可以绑定老人")
    return current_user


@router.get("/elder", response_model=BaseResp[dict], summary="查看已绑定的老人")
def get_bound_elder(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """登录后调用: 有绑定就返回老人信息, 没有则 elder_id 为 null。"""
    _require_family(current_user)
    return ok(_bound_payload(db, current_user))


@router.post("/elder", response_model=BaseResp[dict], summary="验证老人账号密码并绑定")
def bind_elder(
    req: BindElderReq,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """校验老人账号密码, 通过后把 elder_id 写入当前家属账号(持久化, 重新登录仍有效)。

    400: 老人账号或密码错误 / 该账号不是老人账号; 403: 当前账号不是家属。
    """
    _require_family(current_user)

    try:
        elder_user = auth_service.authenticate(db, req.elder_username, req.elder_password)
    except LookupError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    if elder_user.role != "elder" or not elder_user.elder_id:
        raise HTTPException(status_code=400, detail="该账号不是老人账号")

    # get_current_user 返回的是另一个会话里的对象, 这里按主键在本会话重新取一次再改
    user = db.get(User, current_user.id)
    user.elder_id = elder_user.elder_id
    db.commit()
    db.refresh(user)

    data = _bound_payload(db, user)
    # 顺带返回老人 token: 设备列表/绑定接口本就按 elder_id 过滤, 这个 token 作为兜底
    data["elder_token"] = auth_service.issue_token(elder_user)
    return ok(data, msg="绑定成功")


@router.delete("/elder", response_model=BaseResp[dict], summary="解除老人绑定")
def unbind_elder(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """把当前家属账号的 elder_id 置空, 之后重新登录仍是未绑定状态。"""
    _require_family(current_user)

    user = db.get(User, current_user.id)
    user.elder_id = None
    db.commit()
    return ok({"elder_id": None}, msg="已解除绑定")
