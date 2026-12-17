/* 家属端交互逻辑：原生 JS + fetch，无第三方依赖 */
(function () {
    "use strict";

    const TOKEN_KEY = "family_token";
    const USER_KEY = "family_user";
    const ELDER_KEY = "family_elder";              // 已通过账号密码验证的老人
    const ELDER_TOKEN_KEY = "family_elder_token";  // 老人账号的 token, 用于设备接口

    const state = {
        token: localStorage.getItem(TOKEN_KEY) || "",
        user: JSON.parse(localStorage.getItem(USER_KEY) || "null"),
        elder: JSON.parse(localStorage.getItem(ELDER_KEY) || "null"),
        elderToken: localStorage.getItem(ELDER_TOKEN_KEY) || "",
        videoTimer: null,
        alertPage: 1,
        alertPages: 1,
        planPage: 1,
        planPages: 1,
        recordPage: 1,
        recordPages: 1,
        editingPlanId: null
    };

    const $ = (sel) => document.querySelector(sel);

    /* ---------------- 基础工具 ---------------- */

    function toast(msg, isError, durationMs) {
        const box = $("#toast");
        if (!box) return;
        box.textContent = msg;
        box.className = "toast show" + (isError ? " error" : "");
        clearTimeout(toast._t);
        toast._t = setTimeout(() => { box.className = "toast"; }, durationMs || 2200);
    }

    function ask(opts) {
        return new Promise((resolve) => {
            const modal = $("#askModal");
            $("#askTitle").textContent = opts.title || "提示";
            const msg = $("#askMessage");
            msg.textContent = opts.message || "";
            msg.style.display = opts.message ? "block" : "none";

            const wrap = $("#askInputWrap");
            wrap.classList.toggle("hidden", !opts.withInput);
            const input = $("#askInput");
            input.value = opts.defaultValue || "";
            $("#askOk").textContent = opts.confirmText || "确定";

            const close = (val) => {
                modal.classList.remove("show");
                $("#askOk").onclick = null;
                $("#askCancel").onclick = null;
                input.onkeydown = null;
                resolve(val);
            };
            $("#askOk").onclick = () => close(opts.withInput ? input.value.trim() : true);
            $("#askCancel").onclick = () => close(null);
            input.onkeydown = (ev) => { if (ev.key === "Enter") $("#askOk").click(); };

            modal.classList.add("show");
            if (opts.withInput) setTimeout(() => input.focus(), 30);
        });
    }

    async function api(path, options) {
        const opts = Object.assign({}, options || {});
        const headers = Object.assign({}, opts.headers || {});
        if (state.token) headers["Authorization"] = "Bearer " + state.token;
        if (opts.body && typeof opts.body !== "string") {
            headers["Content-Type"] = "application/json";
            opts.body = JSON.stringify(opts.body);
        }
        opts.headers = headers;

        const res = await fetch(path, opts);
        let body = null;
        try { body = await res.json(); } catch (e) { /* 非 JSON 响应 */ }

        if (res.status === 401 && state.token) {
            // 已登录状态下 401 才是"令牌过期"; 登录接口本身 401 是账号密码错
            logout(true);
            throw new Error("登录已过期，请重新登录");
        }
        if (!res.ok || (body && body.code !== 0)) {
            const msg = (body && (body.msg || body.detail)) || ("请求失败 HTTP " + res.status);
            throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
        }
        return body ? body.data : null;
    }

    function deviceApi(path, options) {
        const token = state.elderToken || state.token;
        const opts = Object.assign({}, options || {});
        const headers = Object.assign({}, opts.headers || {});
        if (token) headers["Authorization"] = "Bearer " + token;
        if (opts.body && typeof opts.body !== "string") {
            headers["Content-Type"] = "application/json";
            opts.body = JSON.stringify(opts.body);
        }
        opts.headers = headers;

        return fetch(path, opts).then(async (res) => {
            let body = null;
            try { body = await res.json(); } catch (e) { /* ignore */ }
            if (res.status === 401) {
                throw new Error("老人账号登录已过期，请重新验证");
            }
            if (!res.ok || (body && body.code !== 0)) {
                const msg = (body && (body.msg || body.detail)) || ("请求失败 HTTP " + res.status);
                throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
            }
            return body ? body.data : null;
        });
    }

    function fmtTime(v) {
        if (!v) return "-";
        return String(v).replace("T", " ").slice(0, 19);
    }

    // 统一格式化“处置人”：优先显示姓名，否则显示ID，再否则显示未处置
    function fmtHandler(item) {
        if (item.handled_by_name) return item.handled_by_name;
        if (item.handled_by != null) return "社康医生ID " + item.handled_by;
        if (item.handler_id != null) return "社康医生ID " + item.handler_id;
        return "未处置";
    }

    const ALERT_TYPE = { fall: "跌倒", static: "静止异常", sos: "一键求助" };
    const ORDER_STATUS = { pending: "待派单", processing: "处置中", archived: "已归档" };

    /* ---------------- 登录 / 退出 ---------------- */

    async function doLogin() {
        const username = $("#loginUsername").value.trim();
        const password = $("#loginPassword").value;
        const err = $("#loginErr");
        err.textContent = "";
        if (!username || !password) { err.textContent = "请输入账号和密码"; return; }

        $("#loginBtn").disabled = true;
        try {
            const data = await api("/api/auth/login", { method: "POST", body: { username, password } });
            state.token = data.token;
            state.user = { user_id: data.user_id, role: data.role, elder_id: data.elder_id };
            localStorage.setItem(TOKEN_KEY, state.token);
            localStorage.setItem(USER_KEY, JSON.stringify(state.user));

            if (state.user.role !== "family") {
                toast("当前账号不是家属角色，部分功能可能不可用", true);
            }
            enterApp();
        } catch (e) {
            err.textContent = e.message;
        } finally {
            $("#loginBtn").disabled = false;
        }
    }

    async function doRegister() {
        const username = $("#regUsername").value.trim();
        const password = $("#regPassword").value;
        const err = $("#registerErr");
        err.textContent = "";

        if (username.length < 2) { err.textContent = "登录账号至少 2 位"; return; }
        if (password.length < 6) { err.textContent = "密码至少 6 位"; return; }

        $("#registerBtn").disabled = true;
        try {
            await api("/api/auth/register", {
                method: "POST",
                body: { username, password, role: "family" },
            });

            toast("注册成功，请用新账号登录");
            $("#loginUsername").value = username;
            $("#loginPassword").value = "";
            $("#loginErr").textContent = "";
            $("#registerCard").classList.add("hidden");
            $("#loginCard").classList.remove("hidden");
            $("#regUsername").value = "";
            $("#regPassword").value = "";
        } catch (e) {
            err.textContent = e.message;
        } finally {
            $("#registerBtn").disabled = false;
        }
    }

    function logout(expired) {
        state.token = "";
        state.user = null;
        state.elder = null;
        state.elderToken = "";
        state.tab = "";
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(USER_KEY);
        localStorage.removeItem(ELDER_KEY);
        localStorage.removeItem(ELDER_TOKEN_KEY);
        stopVideo();
        $("#msgBadge").textContent = "";
        $("#msgBadge").classList.add("hidden");
        $("#msgPanel").classList.add("hidden");
        $("#app").classList.add("hidden");
        $("#loginMask").style.display = "flex";
        lockAutofill();
        if (expired) toast("登录已过期，请重新登录", true);
    }

    // 顶栏身份: 必须以「绑定管理」里验证过的老人为准, 未验证时不显示任何老人 ID
    function renderWhoami() {
        const u = state.user || {};
        const elderText = state.elder ? `绑定老人 ID: ${state.elder.elder_id}` : "未绑定老人";
        $("#whoami").textContent = `角色: ${u.role || "-"}　${elderText}`;
    }

    // 登录后从数据库恢复绑定关系: 之前绑定过老人, 重新登录不需要再次验证
    async function restoreElder() {
        if (!state.token) return;
        try {
            const data = await api("/api/family/elder");
            if (data && data.elder_id) {
                state.elder = {
                    elder_id: data.elder_id,
                    username: data.elder_username,
                    elder_name: data.elder_name,
                };
                localStorage.setItem(ELDER_KEY, JSON.stringify(state.elder));
            } else {
                state.elder = null;
                localStorage.removeItem(ELDER_KEY);
            }
        } catch (e) {
            return; // 非家属账号或接口不可用时保持本地状态
        }
        renderWhoami();
        renderElderBind();
        refreshUntakenNotice();
        if (state.tab) switchTab(state.tab);
    }

    function enterApp() {
        $("#loginMask").style.display = "none";
        $("#app").classList.remove("hidden");
        renderWhoami();
        switchTab("video");
        refreshUntakenNotice();
        restoreElder();
    }

    /* ---------------- 标签切换 ---------------- */

    // 未绑定老人时, 告警/用药/视频都不查询、不展示该老人的任何数据
    function guardElder(page) {
        if (page === "alert") {
            $("#alertBody").innerHTML = '<tr><td colspan="6" class="hint">请先在「绑定管理」验证老人账号后再查看</td></tr>';
            $("#alertPageInfo").textContent = "-";
        } else if (page === "medicine") {
            $("#planBody").innerHTML = '<tr><td colspan="6" class="hint">请先在「绑定管理」验证老人账号后再查看</td></tr>';
            $("#planPageInfo").textContent = "-";
            $("#recordBody").innerHTML = '<tr><td colspan="6" class="hint">请先在「绑定管理」验证老人账号后再查看</td></tr>';
            $("#recordPageInfo").textContent = "-";
            $("#statsBars").innerHTML = "";
            $("#statsText").textContent = "请先在「绑定管理」验证老人账号";
        } else if (page === "video") {
            $("#videoSn").innerHTML = '<option value="">请先绑定老人</option>';
            stopVideo();
        }
    }

    function switchTab(name) {
        state.tab = name;
        ["video", "alert", "medicine", "bind"].forEach((t) => {
            $("#tab-" + t).classList.toggle("hidden", t !== name);
        });
        document.querySelectorAll(".sidebar button").forEach((b) => {
            b.classList.toggle("active", b.dataset.tab === name);
        });

        if (name !== "video") stopVideo();
        if (name === "video") { if (!state.elder) guardElder("video"); else loadVideoDevices(); }
        if (name === "alert") { if (!state.elder) guardElder("alert"); else loadAlerts(1); }
        if (name === "medicine") {
            if (!state.elder) guardElder("medicine");
            else { loadPlans(1); loadStats(); searchRecords(1); }
        }
        if (name === "bind") { renderElderBind(); loadDevices(); }
    }

    /* ---------------- 实时视频 ---------------- */

    function refreshFrame(silent) {
        const sn = $("#videoSn").value.trim();
        if (!sn) {
            if (!silent) toast("请先选择摄像头（没有的话先去绑定管理）", true);
            stopVideo();
            return;
        }
        const img = $("#videoImg");
        img.src = `/api/device/live/${encodeURIComponent(sn)}?t=${Date.now()}`;
    }

    function startVideo() {
        const sn = $("#videoSn").value.trim();
        if (!sn) { toast("请先选择摄像头（没有的话先去绑定管理）", true); return; }
        localStorage.setItem("family_video_sn", sn);
        stopVideo();
        $("#videoStatus").innerHTML = '<span class="status-dot"></span>连接中...';
        refreshFrame();
        state.videoTimer = null;
    }

    function stopVideo() {
        if (state.videoTimer) { clearInterval(state.videoTimer); state.videoTimer = null; }
        clearTimeout(state.retryTimer);
        const img = $("#videoImg");
        if (img) img.src = "";
    }

    async function loadVideoDevices() {
        const sel = $("#videoSn");
        if (!sel) return;
        if (!state.elder) { sel.innerHTML = '<option value="">请先绑定老人</option>'; return; }
        try {
            const data = await deviceApi("/api/device/list?bound=true");
            const items = Array.isArray(data) ? data : [];
            const saved = localStorage.getItem("family_video_sn") || sel.value;

            sel.innerHTML = items.length
                ? items.map((d) => `<option value="${d.device_sn}">${d.device_name}</option>`).join("")
                : '<option value="">还没有绑定摄像头</option>';

            if (saved && items.some((d) => d.device_sn === saved)) sel.value = saved;
            else if (items.length) sel.value = items[0].device_sn;
        } catch (e) {
            sel.innerHTML = '<option value="">加载失败，请重新登录</option>';
        }
    }

    function initVideo() {
        loadVideoDevices();

        $("#videoSn").addEventListener("change", () => {
            stopVideo();
            $("#videoStatus").innerHTML = '<span class="status-dot"></span>已切换，点「开始观看」';
        });
        $("#videoStart").addEventListener("click", startVideo);
        $("#detectStart").addEventListener("click", uploadDetectVideo);
        $("#videoStop").addEventListener("click", () => {
            stopVideo();
            $("#videoStatus").innerHTML = '<span class="status-dot"></span>已停止';
        });

        const img = $("#videoImg");
        img.addEventListener("load", () => {
            img.classList.remove("hidden");
            $("#videoPlaceholder").classList.add("hidden");
            $("#videoStatus").innerHTML = '<span class="status-dot online"></span>在线 · 画面已更新 ' + new Date().toLocaleTimeString();
        });
        img.addEventListener("error", () => {
            if (!state.token) return;
            img.classList.add("hidden");
            $("#videoPlaceholder").classList.remove("hidden");
            $("#videoPlaceholder").textContent = "暂无画面（推流端未启动或设备不在线，5 秒后自动重试）";
            $("#videoStatus").innerHTML = '<span class="status-dot offline"></span>离线 / 暂无画面';
            clearTimeout(state.retryTimer);
            state.retryTimer = setTimeout(() => {
                if (!state.token) return;
                if (!$("#tab-video").classList.contains("hidden")) refreshFrame(true);
            }, 5000);
        });
    }

    /* ---------------- 上传视频检测 ---------------- */

    async function uploadDetectVideo() {
        const sn = $("#videoSn").value.trim();
        const input = $("#detectFile");
        const out = $("#detectResult");
        if (!sn) { toast("请先选择摄像头（下拉框里的设备）", true); return; }
        if (!input.files || !input.files[0]) { toast("请先选择一个视频文件", true); return; }

        const fd = new FormData();
        fd.append("device_sn", sn);
        fd.append("file", input.files[0]);
        // 视频一开头人就已经倒在地上的片段, 要放宽"由站到倒"的判定要求
        if ($("#detectLoose").checked) fd.append("require_transition", "false");

        $("#detectStart").disabled = true;
        out.textContent = "检测中… 视频越长越久，请勿关闭页面";
        try {
            const res = await fetch("/api/device/detect", { method: "POST", body: fd });
            const body = await res.json().catch(() => null);
            if (!res.ok || !body || body.code !== 0) {
                throw new Error((body && (body.msg || body.detail)) || ("请求失败 HTTP " + res.status));
            }
            const d = body.data;
            const shots = d.screenshots || [];
            if (!shots.length) {
                out.innerHTML = `检测完成：处理 ${d.frames_processed} 帧，<b>未检测到跌倒</b>。`
                    + "（视频开头人就倒地的话，勾选「视频开头人已倒地」再试）";
                return;
            }
            out.innerHTML = `检测完成：处理 ${d.frames_processed} 帧，发现 <b>${d.fall_events}</b> 次跌倒：`
                + shots.map((s) => `
                    <div style="margin-top:8px">
                        <a href="${s.file_url}" target="_blank">
                            <img src="${s.file_url}" style="width:140px;border-radius:8px;vertical-align:middle" alt="跌倒截图">
                        </a>
                        <span class="hint"> ${s.time_ms}ms · 置信度 ${s.conf}`
                            + (s.alert_id
                                ? ` · 已生成告警 <b>#${s.alert_id}</b>（告警中心可查）`
                                : " · 设备未绑定老人，未生成告警")
                        + `</span>
                    </div>`).join("");
        } catch (e) {
            out.innerHTML = "检测失败：" + e.message;
        } finally {
            $("#detectStart").disabled = false;
        }
    }

    /* ---------------- 告警中心 ---------------- */

    async function loadAlerts(page) {
        state.alertPage = page || 1;
        const handled = $("#alertFilter").value;
        const size = Number($("#alertSize").value);
        let q = `?page=${state.alertPage}&size=${size}`;
        if (handled !== "") q += `&handled=${handled}`;

        const body = $("#alertBody");
        body.innerHTML = '<tr><td colspan="6" class="empty">加载中...</td></tr>';
        try {
            const data = await api("/api/alert" + q);
            state.alertPages = data.pages || 1;

            if (!data.items.length) {
                body.innerHTML = '<tr><td colspan="6" class="empty">暂无告警</td></tr>';
            } else {
                body.innerHTML = data.items.map((a) => {
                    const type = ALERT_TYPE[a.alert_type] || a.alert_type;
                    const shot = a.screenshot_url
                        ? `<img class="thumb" src="${a.screenshot_url}" alt="截图">`
                        : '<span class="hint">无</span>';

                    const handlerText = fmtHandler(a);
                    const handleTimeText = fmtTime(a.handle_time);

                    // 已处置：状态列直接附带显示处置人、处置时间
                    const badge = a.is_handled
                        ? `<span class="badge ok">已处置</span>
                           <div class="hint" style="margin-top:4px;">处置人：${handlerText}</div>
                           <div class="hint">处置时间：${handleTimeText}</div>`
                        : '<span class="badge warn">未处置</span>';

                    const handleBtn = a.is_handled
                        ? '<button class="btn small" disabled>已处置</button>'
                        : `<button class="btn small danger" data-handle="${a.id}">标记已处置</button>`;

                    return `<tr>
                        <td>${a.id}</td>
                        <td>${shot}</td>
                        <td>${type}</td>
                        <td>${fmtTime(a.create_time)}</td>
                        <td>${badge}</td>
                        <td>
                            <button class="btn small" data-detail="${a.id}">详情</button>
                            ${handleBtn}
                        </td>
                    </tr>`;
                }).join("");
            }
            $("#alertPageInfo").textContent = `第 ${data.page || state.alertPage} / ${state.alertPages} 页，共 ${data.total} 条`;
            $("#alertPrev").disabled = state.alertPage <= 1;
            $("#alertNext").disabled = state.alertPage >= state.alertPages;
        } catch (e) {
            body.innerHTML = `<tr><td colspan="6" class="empty">${e.message}</td></tr>`;
        }
    }

    async function openAlertDetail(id) {
        try {
            const d = await api(`/api/alert/${id}`);
            const shot = $("#detailShot");
            if (d.screenshot_url) {
                shot.src = d.screenshot_url;
                shot.classList.remove("hidden");
            } else {
                shot.removeAttribute("src");
                shot.classList.add("hidden");
            }

            const handlerText = fmtHandler(d);
            const handleTimeText = fmtTime(d.handle_time);

            const rows = [
                ["告警 ID", d.id],
                ["老人", d.elder_name || ("ID " + d.elder_id)],
                ["类型", ALERT_TYPE[d.alert_type] || d.alert_type],
                ["发生时间", fmtTime(d.create_time)],
                ["处置状态", d.is_handled ? "已处置" : "未处置"],
                ["处置人", handlerText],
                ["处置时间", handleTimeText],
                ["工单号", d.order_id || "-"],
                ["工单状态", ORDER_STATUS[d.order_status] || d.order_status || "-"]
            ];
            $("#detailKv").innerHTML = rows
                .map(([k, v]) => `<div class="k">${k}</div><div>${v == null ? "-" : v}</div>`)
                .join("");

            const btn = $("#detailHandle");
            btn.classList.remove("hidden");
            btn.disabled = !!d.is_handled;
            btn.textContent = d.is_handled ? "已处置" : "标记已处置";
            btn.dataset.id = d.id;

            $("#alertModal").classList.add("show");
        } catch (e) {
            toast(e.message, true);
        }
    }

    async function handleAlert(id) {
        try {
            await api(`/api/alert/${id}/handle`, { method: "POST" });
            toast("已标记为已处置");
            $("#alertModal").classList.remove("show");
            loadAlerts(state.alertPage);
        } catch (e) {
            toast(e.message, true);
        }
    }

    function initAlerts() {
        $("#alertRefresh").addEventListener("click", () => loadAlerts(1));
        $("#alertFilter").addEventListener("change", () => loadAlerts(1));
        $("#alertSize").addEventListener("change", () => loadAlerts(1));
        $("#alertPrev").addEventListener("click", () => loadAlerts(state.alertPage - 1));
        $("#alertNext").addEventListener("click", () => loadAlerts(state.alertPage + 1));

        $("#alertBody").addEventListener("click", (ev) => {
            const detailBtn = ev.target.closest("[data-detail]");
            if (detailBtn) { openAlertDetail(Number(detailBtn.dataset.detail)); return; }
            const handleBtn = ev.target.closest("[data-handle]");
            if (handleBtn) { handleAlert(Number(handleBtn.dataset.handle)); }
        });

        $("#detailClose").addEventListener("click", () => $("#alertModal").classList.remove("show"));
        $("#alertModal").addEventListener("click", (ev) => {
            if (ev.target.id === "alertModal") $("#alertModal").classList.remove("show");
        });
        $("#detailHandle").addEventListener("click", (ev) => handleAlert(Number(ev.target.dataset.id)));
    }

    /* ---------------- 用药计划 ---------------- */

    async function loadPlans(page) {
        state.planPage = page || 1;
        const status = $("#planStatus").value;
        let q = `?page=${state.planPage}&size=10`;
        if (status !== "") q += `&status=${status}`;

        const body = $("#planBody");
        body.innerHTML = '<tr><td colspan="6" class="empty">加载中...</td></tr>';
        try {
            const data = await api("/api/medicine/plans" + q);
            state.planPages = data.pages || 1;

            if (!data.items.length) {
                body.innerHTML = '<tr><td colspan="6" class="empty">暂无用药计划</td></tr>';
            } else {
                body.innerHTML = data.items.map((p) => `<tr>
                    <td>${p.id}</td>
                    <td>${p.medicine_name}</td>
                    <td>${p.take_time || "-"}</td>
                    <td>${p.cycle === "daily" ? "每天" : p.cycle === "two_day" ? "隔天" : p.cycle}</td>
                    <td>${p.status ? '<span class="badge ok">启用</span>' : '<span class="badge off">停用</span>'}</td>
                    <td>
                        <button class="btn small" data-edit="${p.id}">编辑</button>
                        <button class="btn small danger" data-del="${p.id}">删除</button>
                    </td>
                </tr>`).join("");
            }
            $("#planPageInfo").textContent = `第 ${data.page || state.planPage} / ${state.planPages} 页，共 ${data.total} 条`;
            $("#planPrev").disabled = state.planPage <= 1;
            $("#planNext").disabled = state.planPage >= state.planPages;

            state.plans = data.items;
        } catch (e) {
            body.innerHTML = `<tr><td colspan="6" class="empty">${e.message}</td></tr>`;
        }
    }

    function openPlanModal(plan) {
        state.editingPlanId = plan ? plan.id : null;
        $("#planModalTitle").textContent = plan ? "编辑用药计划" : "新增用药计划";
        $("#planName").value = plan ? plan.medicine_name : "";
        $("#planTime").value = plan && plan.take_time ? plan.take_time.slice(0, 5) : "";
        $("#planCycle").value = plan ? plan.cycle : "daily";
        $("#planStatusField").value = plan ? String(plan.status) : "1";
        $("#planStatusWrap").style.display = plan ? "block" : "none";
        $("#planModal").classList.add("show");
    }

    async function savePlan() {
        const name = $("#planName").value.trim();
        const time = $("#planTime").value;
        const cycle = $("#planCycle").value;
        const status = Number($("#planStatusField").value);

        if (!name) { toast("请填写药品名称", true); return; }
        if (!time) { toast("请选择服药时间", true); return; }

        const body = { medicine_name: name, take_time: time.length === 5 ? time + ":00" : time, cycle };
        try {
            if (state.editingPlanId) {
                body.status = status;
                await api(`/api/medicine/plans/${state.editingPlanId}`, { method: "PUT", body });
                toast("已保存修改");
            } else {
                await api("/api/medicine/plans", { method: "POST", body });
                toast("已新增计划");
            }
            $("#planModal").classList.remove("show");
            loadPlans(state.planPage);
        } catch (e) {
            toast(e.message, true);
        }
    }

    async function deletePlan(id) {
        const ok = await ask({ title: "删除确认", message: `确定删除用药计划 ${id} 吗？该计划下的服药记录也会一起删除。`, confirmText: "删除" });
        if (!ok) return;
        try {
            await api(`/api/medicine/plans/${id}`, { method: "DELETE" });
            toast("已删除");
            loadPlans(state.planPage);
        } catch (e) {
            toast(e.message, true);
        }
    }

    /* ---------------- 服药记录 + 统计 ---------------- */

    function todayStr(offsetDays) {
        const d = new Date();
        d.setDate(d.getDate() + (offsetDays || 0));
        return d.toISOString().slice(0, 10);
    }

    async function loadStats() {
        try {
            const data = await api("/api/medicine/records/stats?days=7");
            const bars = (data.daily || []).map((d) => {
                const h = Math.max(3, Math.round(d.rate));
                return `<div class="bar-item" title="${d.date} 已服${d.taken}/共${d.total}">
                    <div class="bar-rate">${d.rate}%</div>
                    <div class="bar-fill" style="height:${h}%"></div>
                    <div class="bar-date">${d.date.slice(5)}</div>
                </div>`;
            }).join("");
            $("#statsBars").innerHTML = bars || '<div class="empty">暂无数据</div>';
            $("#statsText").textContent = `近 7 天：共确认 ${data.total} 次，已服 ${data.taken} 次，未服 ${data.untaken} 次，按时服药率 ${data.rate}%`;
        } catch (e) {
            $("#statsText").textContent = "统计加载失败：" + e.message;
        }
    }

    async function searchRecords(page) {
        state.recordPage = page || 1;
        const start = $("#recordStart").value;
        const end = $("#recordEnd").value;
        let q = `?page=${state.recordPage}&size=10`;
        if (start) q += `&start_date=${start}`;
        if (end) q += `&end_date=${end}`;

        const body = $("#recordBody");
        body.innerHTML = '<tr><td colspan="5" class="empty">加载中...</td></tr>';
        try {
            const data = await api("/api/medicine/record" + q);
            state.recordPages = data.pages || 1;

            if (!data.items.length) {
                body.innerHTML = '<tr><td colspan="5" class="empty">该时间段没有服药记录</td></tr>';
            } else {
                body.innerHTML = data.items.map((r) => `<tr>
                    <td>${r.id}</td>
                    <td>${r.plan_id}</td>
                    <td>${r.remind_date}</td>
                    <td>${r.take_result === "taken" ? '<span class="badge ok">已服</span>' : '<span class="badge warn">未服</span>'}</td>
                    <td>${fmtTime(r.record_time)}</td>
                </tr>`).join("");
            }
            $("#recordPageInfo").textContent = `第 ${data.page || state.recordPage} / ${state.recordPages} 页，共 ${data.total} 条`;
            $("#recordPrev").disabled = state.recordPage <= 1;
            $("#recordNext").disabled = state.recordPage >= state.recordPages;
        } catch (e) {
            body.innerHTML = `<tr><td colspan="5" class="empty">${e.message}</td></tr>`;
        }
    }

    function initMedicine() {
        $("#planStatus").addEventListener("change", () => loadPlans(1));
        $("#planRefresh").addEventListener("click", () => loadPlans(state.planPage));
        $("#planPrev").addEventListener("click", () => loadPlans(state.planPage - 1));
        $("#planNext").addEventListener("click", () => loadPlans(state.planPage + 1));
        $("#planAdd").addEventListener("click", () => openPlanModal(null));
        $("#planCancel").addEventListener("click", () => $("#planModal").classList.remove("show"));
        $("#planSave").addEventListener("click", savePlan);
        $("#planModal").addEventListener("click", (ev) => {
            if (ev.target.id === "planModal") $("#planModal").classList.remove("show");
        });

        $("#planBody").addEventListener("click", (ev) => {
            const editBtn = ev.target.closest("[data-edit]");
            if (editBtn) {
                const id = Number(editBtn.dataset.edit);
                const plan = (state.plans || []).find((p) => p.id === id);
                openPlanModal(plan);
                return;
            }
            const delBtn = ev.target.closest("[data-del]");
            if (delBtn) deletePlan(Number(delBtn.dataset.del));
        });

        $("#recordStart").value = todayStr(-6);
        $("#recordEnd").value = todayStr(0);
        $("#recordSearch").addEventListener("click", () => searchRecords(1));
        $("#recordPrev").addEventListener("click", () => searchRecords(state.recordPage - 1));
        $("#recordNext").addEventListener("click", () => searchRecords(state.recordPage + 1));
    }

    /* ---------------- 绑定管理 ---------------- */

    async function loadElderInfo(boundItems) {
        const box = $("#bindElderInfo");
        if (!box) return;
        if (!state.elder) {
            box.textContent = "未绑定（请先在上方验证老人账号）";
            return;
        }
        let name = (boundItems || []).find((d) => d.elder_name)?.elder_name;
        if (!name) {
            try {
                const elder = await api(`/api/elder/${state.elder.elder_id}`);
                name = elder.elder_name;
            } catch (e) { /* 取不到名字就只显示 ID */ }
        }
        box.textContent = `ID ${state.elder.elder_id}${name ? " · " + name : ""}`;

        const out = $("#elderBindResult");
        if (out) {
            out.textContent = `已绑定老人：${state.elder.username}（ID ${state.elder.elder_id}${name ? " · " + name : ""}）`;
        }
    }

    function renderElderBind() {
        const out = $("#elderBindResult");
        if (!out) return;
        const bound = !!state.elder;
        $("#elderUsername").classList.toggle("hidden", bound);
        $("#elderPassword").classList.toggle("hidden", bound);
        $("#elderBindBtn").classList.toggle("hidden", bound);
        $("#elderUnbindBtn").classList.toggle("hidden", !bound);

        if (bound) {
            out.textContent = `已绑定老人：${state.elder.username}（ID ${state.elder.elder_id}）`;
        } else {
            // 未绑定: 每次进来都从空白开始, 不保留也不自动填充上次的老人账号
            $("#elderUsername").value = "";
            $("#elderPassword").value = "";
            out.textContent = "当前未绑定老人，请输入老人账号密码完成绑定";
        }
    }

    async function verifyElder() {
        const username = $("#elderUsername").value.trim();
        const password = $("#elderPassword").value;
        const out = $("#elderBindResult");
        if (!username || !password) { out.textContent = "请填写老人的账号和密码"; return; }

        $("#elderBindBtn").disabled = true;
        try {
            // 绑定关系写库(user.elder_id), 退出后重新登录也不需再验证
            const data = await api("/api/family/elder", {
                method: "POST",
                body: { elder_username: username, elder_password: password },
            });

            state.elderToken = data.elder_token || "";
            state.elder = { elder_id: data.elder_id, username: data.elder_username || username };
            localStorage.setItem(ELDER_TOKEN_KEY, state.elderToken);
            localStorage.setItem(ELDER_KEY, JSON.stringify(state.elder));

            $("#elderUsername").value = "";
            $("#elderPassword").value = "";
            toast("老人账号验证通过，已绑定");
            renderElderBind();
            renderWhoami();
            refreshUntakenNotice();
            loadDevices();
            loadVideoDevices();
        } catch (e) {
            out.textContent = "验证失败：" + e.message;
        } finally {
            $("#elderBindBtn").disabled = false;
        }
    }

    async function clearElder() {
        try {
            await api("/api/family/elder", { method: "DELETE" });
        } catch (e) {
            toast(e.message, true);
            return;
        }
        state.elder = null;
        state.elderToken = "";
        localStorage.removeItem(ELDER_KEY);
        localStorage.removeItem(ELDER_TOKEN_KEY);
        renderElderBind();
        renderWhoami();
        refreshUntakenNotice();
        loadDevices();
        guardElder("video");
        $("#msgPanel").classList.add("hidden");
        toast("已解除老人绑定");
    }

    async function doBind(sn, defaultName) {
        const elderId = state.elder && state.elder.elder_id;
        if (!elderId) { toast("请先在「绑定老人」里输入老人账号密码", true); return; }

        const name = await ask({
            title: "给摄像头起个名字", message: "例如：客厅 / 卧室",
            withInput: true, defaultValue: defaultName || "客厅", confirmText: "绑定"
        });
        if (name === null) return;
        if (!name) { toast("名字不能为空", true); return; }

        try {
            await deviceApi("/api/device/bind", {
                method: "POST",
                body: { device_sn: sn, elder_id: elderId, device_name: name },
            });
            toast(`已绑定：${name}`);
            loadDevices();
        } catch (e) {
            toast(e.message, true);
        }
    }

    async function doRename(sn, current) {
        const name = await ask({
            title: "修改设备名", message: "例如：卧室",
            withInput: true, defaultValue: current || "", confirmText: "保存"
        });
        if (name === null) return;
        if (!name) return;
        try {
            await deviceApi("/api/device/rename", { method: "POST", body: { device_sn: sn, device_name: name } });
            toast("已改名");
            loadDevices();
        } catch (e) {
            toast(e.message, true);
        }
    }

    async function loadDevices() {
        const boundBody = $("#deviceList");
        const availBody = $("#availableList");
        if (!boundBody || !availBody) return;

        availBody.innerHTML = '<tr><td colspan="3" class="hint">加载中...</td></tr>';
        boundBody.innerHTML = '<tr><td colspan="4" class="hint">加载中...</td></tr>';

        if (!state.elder) {
            const tip = "请先在上方输入老人账号密码完成绑定";
            availBody.innerHTML = `<tr><td colspan="3" class="hint">${tip}</td></tr>`;
            boundBody.innerHTML = `<tr><td colspan="4" class="hint">${tip}</td></tr>`;
            loadElderInfo([]);
            return;
        }

        try {
            const [bound, available] = await Promise.all([
                deviceApi("/api/device/list?bound=true"),
                deviceApi("/api/device/list?bound=false"),
            ]);
            const boundItems = Array.isArray(bound) ? bound : [];
            const availItems = Array.isArray(available) ? available : [];
            loadElderInfo(boundItems);

            availBody.innerHTML = availItems.length
                ? availItems.map((d) => `
                    <tr>
                        <td>${d.device_name}</td>
                        <td>${d.status === "online" ? "🟢 在线" : "⚪ 离线"}</td>
                        <td><button class="btn primary" data-bind="${d.device_sn}" data-name="${d.device_name}">绑定</button></td>
                    </tr>`).join("")
                : '<tr><td colspan="3" class="hint">没有待绑定的设备，请先在摄像头端开始推流</td></tr>';

            boundBody.innerHTML = boundItems.length
                ? boundItems.map((d) => `
                    <tr>
                        <td>${d.device_name}</td>
                        <td>${d.elder_name || "-"}</td>
                        <td>${d.status === "online" ? "🟢" : "⚪"}</td>
                        <td>
                            <button class="btn" data-rename="${d.device_sn}" data-current="${d.device_name}">改名</button>
                            <button class="btn" data-unbind="${d.device_sn}">解绑</button>
                        </td>
                    </tr>`).join("")
                : '<tr><td colspan="4" class="hint">还没有绑定任何摄像头</td></tr>';
        } catch (e) {
            availBody.innerHTML = `<tr><td colspan="3" class="hint">加载失败：${e.message}</td></tr>`;
            boundBody.innerHTML = `<tr><td colspan="4" class="hint">加载失败：${e.message}</td></tr>`;
        }
        loadVideoDevices();
    }

    async function doUnbind(sn) {
        const ok = await ask({
            title: "解绑确认",
            message: "解绑后家属看不到这台摄像头的画面和告警，确定吗？",
            confirmText: "解绑"
        });
        if (!ok) return;
        try {
            await deviceApi("/api/device/unbind", { method: "POST", body: { device_sn: sn } });
            toast("已解绑");
            loadDevices();
        } catch (e) {
            toast(e.message, true);
        }
    }

    /* ---------------- 未服提醒(纯前端, 只用现有接口) ----------------
     * 后端定时任务会把"超时没确认"的药自动补记成未服(medicine_record)。
     * 这里 30 秒轮询一次今天的服药记录 + 用药计划(都是现有接口),
     * 发现新增的"未服"就弹红色提醒 + 顶栏红点, 家属不用翻记录也能被提醒到。
     */

    let _msgTimer = null;
    let _untakenSeen = new Set();
    let _msgFirstLoad = true;

    function todayYMD() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    async function refreshUntakenNotice() {
        if (!state.token) return;
        if (!state.elder) {
            // 未绑定老人: 不查询服药记录, 也不显示任何老人信息/红点
            const badge = $("#msgBadge");
            badge.textContent = "";
            badge.classList.add("hidden");
            $("#msgList").innerHTML = '<p class="hint">请先在「绑定管理」验证老人账号</p>';
            _untakenSeen = new Set();
            _msgFirstLoad = true;
            return;
        }
        try {
            const todayStr = todayYMD();
            const [recPage, planPage] = await Promise.all([
                api(`/api/medicine/record?start_date=${todayStr}&end_date=${todayStr}&size=100`),
                api("/api/medicine/plans?size=100"),
            ]);
            const planMap = {};
            ((planPage && planPage.items) || []).forEach((p) => { planMap[p.id] = p; });

            const untaken = ((recPage && recPage.items) || []).filter((r) => r.take_result === "untaken");

            // 红点 = 今天未服次数
            const badge = $("#msgBadge");
            badge.textContent = untaken.length > 0 ? String(untaken.length) : "";
            badge.classList.toggle("hidden", untaken.length === 0);

            // 新出现的未服(或刚打开页面时已经有未服) -> 红色弹条提醒
            const fresh = untaken.filter((r) => !_untakenSeen.has(r.id));
            untaken.forEach((r) => _untakenSeen.add(r.id));
            if (fresh.length) {
                if (_msgFirstLoad) {
                    toast(`⚠ 今日已有 ${untaken.length} 次未按时服药，请尽快联系老人`, true, 8000);
                } else {
                    const r = fresh[fresh.length - 1];
                    const p = planMap[r.plan_id] || {};
                    toast(`⚠ 「${p.medicine_name || "用药计划"}」${String(p.take_time || "").slice(0, 5)} 未按时服药，请尽快联系老人`, true, 8000);
                }
            }
            _msgFirstLoad = false;

            // 面板 = 今天的未服明细
            $("#msgList").innerHTML = untaken.length
                ? untaken.map((r) => {
                    const p = planMap[r.plan_id] || {};
                    return `
                    <div class="msg-item unread">
                        <div class="msg-title">⚠ 未按时服药</div>
                        <div class="msg-content">「${p.medicine_name || "用药计划#" + r.plan_id}」计划 ${String(p.take_time || "").slice(0, 5)} · ${r.remind_date || ""}</div>
                        <div class="msg-time">${r.record_time || ""} 记录</div>
                    </div>`;
                }).join("")
                : '<p class="hint">今天没有未服记录</p>';
        } catch { /* 静默失败, 30 秒后下一轮再试 */ }
    }

    function initUntakenNotice() {
        $("#msgBtn").addEventListener("click", () => {
            if (!state.elder) { toast("请先在「绑定管理」验证老人账号", true); return; }
            $("#msgPanel").classList.toggle("hidden");
            refreshUntakenNotice();
        });
        $("#msgClose").addEventListener("click", () => $("#msgPanel").classList.add("hidden"));
        refreshUntakenNotice();
        _msgTimer = setInterval(refreshUntakenNotice, 30000);  // 30 秒轮询, 有新未服立刻提醒
    }

    /* ---------------- 禁止浏览器自动填充账号密码 ---------------- */
    // Chrome/Edge 会无视 autocomplete=off 直接填已保存的账号密码。
    // 这里把输入框初始设为 readonly(自动填充会跳过), 用户点击后才解锁, 保证每次打开都是空白。
    const AUTOFILL_IDS = ["loginUsername", "loginPassword", "regUsername", "regPassword",
                          "elderUsername", "elderPassword"];

    function lockAutofill() {
        AUTOFILL_IDS.forEach((id) => {
            const el = $("#" + id);
            if (!el) return;
            el.value = "";
            el.dataset.touched = "";
            el.setAttribute("readonly", "readonly");
            if (!el.dataset.unlockBound) {
                el.dataset.unlockBound = "1";
                // 点击/触摸/聚焦/按键 任一动作都先解锁, 避免 readonly 挡住正常输入
                ["pointerdown", "mousedown", "touchstart", "focus", "keydown"].forEach((ev) => {
                    el.addEventListener(ev, () => {
                        el.removeAttribute("readonly");
                        el.dataset.touched = "1";
                    });
                });
            }
        });
        // 有些浏览器在 load 之后才自动填充, 再兜一次(只清没动过的框, 不影响正在输入)
        setTimeout(() => {
            AUTOFILL_IDS.forEach((id) => {
                const el = $("#" + id);
                if (el && !el.dataset.touched) {
                    el.value = "";
                    el.setAttribute("readonly", "readonly");
                }
            });
        }, 500);
    }

    /* ---------------- 启动 ---------------- */

    function boot() {
        lockAutofill();
        $("#loginBtn").addEventListener("click", doLogin);
        $("#registerBtn").addEventListener("click", doRegister);
        $("#toRegister").addEventListener("click", () => {
            $("#loginCard").classList.add("hidden");
            $("#registerCard").classList.remove("hidden");
            $("#registerErr").textContent = "";
        });
        $("#toLogin").addEventListener("click", () => {
            $("#registerCard").classList.add("hidden");
            $("#loginCard").classList.remove("hidden");
        });
        $("#loginPassword").addEventListener("keydown", (ev) => { if (ev.key === "Enter") doLogin(); });
        $("#logoutBtn").addEventListener("click", () => logout(false));

        document.querySelectorAll(".sidebar button").forEach((btn) => {
            btn.addEventListener("click", () => switchTab(btn.dataset.tab));
        });

        initVideo();
        initAlerts();
        initMedicine();
        initUntakenNotice();
        renderElderBind();
        $("#elderBindBtn").addEventListener("click", verifyElder);
        $("#elderPassword").addEventListener("keydown", (ev) => { if (ev.key === "Enter") verifyElder(); });
        $("#elderUnbindBtn").addEventListener("click", clearElder);
        $("#availableList").addEventListener("click", (ev) => {
            const btn = ev.target.closest("[data-bind]");
            if (btn) doBind(btn.dataset.bind, btn.dataset.name);
        });
        $("#deviceList").addEventListener("click", (ev) => {
            const renameBtn = ev.target.closest("[data-rename]");
            if (renameBtn) { doRename(renameBtn.dataset.rename, renameBtn.dataset.current); return; }
            const unbindBtn = ev.target.closest("[data-unbind]");
            if (unbindBtn) doUnbind(unbindBtn.dataset.unbind);
        });

        if (state.token) {
            enterApp();
        }
    }

    boot();
})();