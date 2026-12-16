// ================== 全局配置 ==================
const API_BASE = "";

// 当前看板里的工单缓存，供独立编辑画面使用
let ordersMap = {};
let _autoTimer = null;

// ================== 登录态 UI ==================
function getToken() {
    return localStorage.getItem('token') || '';
}

function getUserId() {
    return parseInt(localStorage.getItem('user_id') || '1', 10) || 1;
}

function authHeaders() {
    const token = getToken();
    return token ? { 'Authorization': `Bearer ${token}` } : {};
}

function updateLoginUI() {
    const token = getToken();
    const username = localStorage.getItem('username') || '社康医生';
    const loginLayer = document.getElementById('login-layer');
    const logoutBtn = document.getElementById('logoutBtn');
    const loginStatus = document.getElementById('loginStatus');

    if (token) {
        if (loginLayer) {
            loginLayer.classList.remove('d-flex');
            loginLayer.classList.add('d-none');
        }
        if (loginStatus) {
            loginStatus.innerText = `${username} (已登录)`;
        }
        if (logoutBtn) {
            logoutBtn.classList.remove('d-none');
        }
        return true;
    } else {
        if (loginLayer) {
            loginLayer.classList.remove('d-none');
            loginLayer.classList.add('d-flex');
        }
        if (logoutBtn) {
            logoutBtn.classList.add('d-none');
        }
        if (loginStatus) {
            loginStatus.innerText = '未登录';
        }
        return false;
    }
}

// ================== 初始化 ==================
document.addEventListener("DOMContentLoaded", () => {
    // 清理之前可能保存过的账号密码
    localStorage.removeItem('social_saved_username');
    localStorage.removeItem('social_saved_password');

    // 登录/注册输入框强制清空，避免浏览器自动填入
    const userInput = document.getElementById('login-username');
    const pwdInput = document.getElementById('login-password');
    if (userInput) userInput.value = '';
    if (pwdInput) pwdInput.value = '';

    toggleAuthMode('login');

    if (updateLoginUI()) {
        loadElders();
        startAutoRefresh();
    }
});

// 登录/注册表单切换
function toggleAuthMode(mode) {
    const loginBox = document.getElementById('login-box');
    const registerBox = document.getElementById('register-box');
    const tabLogin = document.getElementById('tab-login');
    const tabRegister = document.getElementById('tab-register');

    if (!loginBox || !registerBox) return;

    if (mode === 'register') {
        loginBox.classList.add('d-none');
        registerBox.classList.remove('d-none');
        tabLogin?.classList.remove('active');
        tabRegister?.classList.add('active');
    } else {
        registerBox.classList.add('d-none');
        loginBox.classList.remove('d-none');
        tabRegister?.classList.remove('active');
        tabLogin?.classList.add('active');
    }
}

// 登录
function doLogin() {
    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value.trim();

    if (!username || !password) {
        alert("请输入账号和密码！");
        return;
    }

    axios.post(`${API_BASE}/api/auth/login`, { username, password })
        .then(res => {
            if (res.data.code === 0) {
                const data = res.data.data || {};
                localStorage.setItem('token', data.token);
                localStorage.setItem('username', data.username || username);
                localStorage.setItem('user_id', data.user_id || 1);
                localStorage.setItem('role', data.role || 'social');

                updateLoginUI();
                alert("✅ 登录成功！");
                loadElders();
                startAutoRefresh();
            } else {
                alert("登录失败：" + (res.data.msg || '账号或密码错误'));
            }
        })
        .catch(err => {
            console.error(err);
            alert("账号或密码错误，请检查后端是否启动！");
        });
}

// 注册社康账号并自动登录
function doRegister() {
    const username = document.getElementById('reg-username').value.trim();
    const password = document.getElementById('reg-password').value.trim();
    const phoneInput = document.getElementById('reg-phone');
    const phone = phoneInput ? phoneInput.value.trim() : '';

    if (!username || !password) {
        alert("请填写账号和密码！");
        return;
    }

    const payload = {
        username,
        password,
        role: 'social'
    };
    if (phone) payload.phone = phone;

    axios.post(`${API_BASE}/api/auth/register`, payload)
        .then(res => {
            if (res.data.code === 0) {
                alert("✅ 注册成功，正在登录...");
                localStorage.setItem('username', username);
                document.getElementById('login-username').value = username;
                document.getElementById('login-password').value = password;
                toggleAuthMode('login');
                doLogin();
            } else {
                alert("注册失败：" + (res.data.msg || '未知错误'));
            }
        })
        .catch(err => {
            console.error(err);
            const msg = err.response?.data?.msg || '注册失败，请检查账号是否已存在';
            alert(msg);
        });
}

// 退出登录
function logout() {
    if (confirm("确定要退出登录吗？")) {
        localStorage.removeItem('token');
        localStorage.removeItem('username');
        localStorage.removeItem('user_id');
        localStorage.removeItem('role');
        location.reload();
    }
}

// ================== 页面导航切换 ==================
function switchView(viewId) {
    document.querySelectorAll('.view-section').forEach(el => el.classList.add('d-none'));
    const target = document.getElementById(viewId);
    if (target) target.classList.remove('d-none');

    if (viewId === 'view-elder') loadElders();
    if (viewId === 'view-order') loadOrders();
    if (viewId === 'view-dashboard') loadDashboard();
}

// 自动刷新：每 15 秒刷新当前可见页面
function startAutoRefresh() {
    if (_autoTimer) return;
    _autoTimer = setInterval(() => {
        const visible = (id) => {
            const el = document.getElementById(id);
            return el && !el.classList.contains('d-none');
        };
        if (visible('view-order')) loadOrders();
        else if (visible('view-dashboard')) loadDashboard();
    }, 15000);
}

// ================== 1. 老人档案 ==================
function loadElders() {
    axios.get(`${API_BASE}/api/elder?page=1&size=50`)
        .then(res => {
            const tbody = document.getElementById('elderTableBody');
            if (!tbody) return;
            tbody.innerHTML = '';

            const data = res.data.data;
            const items = Array.isArray(data) ? data : (data.items || []);

            items.forEach(elder => {
                const genderStr = elder.gender === 1 ? '男' : (elder.gender === 2 ? '女' : '未知');
                tbody.innerHTML += `
                    <tr>
                        <td>${elder.id}</td>
                        <td>${elder.elder_name}</td>
                        <td>${genderStr}</td>
                        <td>${elder.age || '未填'}</td>
                        <td>${elder.phone || '未填'}</td>
                        <td>${elder.address || '未填'}</td>
                    </tr>
                `;
            });
        })
        .catch(err => console.error("加载老人失败", err));
}

// ================== 2. 工单看板 ==================
function loadOrders() {
    axios.get(`${API_BASE}/api/work-order`)
        .then(res => {
            const orders = res.data.data || [];
            ordersMap = {};

            const pList = document.getElementById('order-pending');
            const prList = document.getElementById('order-processing');
            const aList = document.getElementById('order-archived');

            if (!pList || !prList || !aList) return;
            pList.innerHTML = '';
            prList.innerHTML = '';
            aList.innerHTML = '';

            orders.forEach(order => {
                ordersMap[order.id] = order;
                const status = order.status || order.order_status;

                let btnHtml = '';
                if (status === 'pending') {
                    btnHtml = `<button class="btn btn-sm btn-primary mt-2 w-100" onclick="openOrderEdit(${order.id})">接单/编辑处置</button>`;
                } else if (status === 'processing') {
                    btnHtml = `<button class="btn btn-sm btn-success mt-2 w-100" onclick="openOrderEdit(${order.id})">编辑处置/归档</button>`;
                } else if (status === 'archived') {
                    btnHtml = `
                        <button class="btn btn-sm btn-outline-success mt-2 w-100" onclick="openOrderEdit(${order.id})">查看/编辑处置</button>
                        <button class="btn btn-sm btn-danger mt-2 w-100" onclick="deleteOrder(${order.id})">🗑️ 删除记录</button>
                    `;
                }

                const card = `
                    <div class="order-card">
                        <div class="fw-bold">工单 #${order.id}</div>
                        <div class="small text-muted">老人ID: ${order.elder_id} | 告警ID: ${order.alert_id}</div>
                        ${order.handler_id ? `<div class="small text-primary">处置人ID: ${order.handler_id}</div>` : ''}
                        ${order.handle_content ? `<div class="small mt-1 text-success">处置: ${order.handle_content}</div>` : ''}
                        ${btnHtml}
                    </div>
                `;

                if (status === 'pending') pList.innerHTML += card;
                else if (status === 'processing') prList.innerHTML += card;
                else if (status === 'archived') aList.innerHTML += card;
            });
        })
        .catch(err => console.error("加载工单失败", err));
}

// ================== 独立工单编辑画面 ==================
function openOrderEdit(orderId) {
    const order = ordersMap[orderId];
    if (!order) {
        alert("未找到该工单数据，请刷新看板后重试");
        return;
    }

    const status = order.status || order.order_status;

    document.getElementById('edit-order-id').innerText = order.id;
    document.getElementById('edit-elder-id').innerText = order.elder_id;
    document.getElementById('edit-alert-id').innerText = order.alert_id ?? '无';
    document.getElementById('edit-order-status').innerText = status;

    // 处置人默认用当前登录账号 ID
    document.getElementById('edit-handler-id').value =
        order.handler_id || getUserId();

    document.getElementById('edit-handle-content').value =
        order.handle_content || '';

    // 默认当前时间（datetime-local 需要 YYYY-MM-DDTHH:mm）
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    const localISO = now.toISOString().slice(0, 16);
    const timeInput = document.getElementById('edit-handle-time');
    if (timeInput) timeInput.value = localISO;

    // 不同状态控制按钮
    const assignBtn = document.getElementById('edit-assign-btn');
    const submitBtn = document.getElementById('edit-submit-btn');

    if (assignBtn) {
        if (status === 'pending') assignBtn.classList.remove('d-none');
        else assignBtn.classList.add('d-none');
    }
    if (submitBtn) {
        if (status === 'archived') {
            submitBtn.innerText = '保存修改';
        } else {
            submitBtn.innerText = '保存处置并归档';
        }
    }

    document.querySelectorAll('.view-section').forEach(el => el.classList.add('d-none'));
    document.getElementById('view-order-edit').classList.remove('d-none');
}

function cancelOrderEdit() {
    document.getElementById('view-order-edit').classList.add('d-none');
    switchView('view-order');
}

// 仅接单
function submitAssignOnly() {
    const orderId = document.getElementById('edit-order-id').innerText;
    const handlerId = parseInt(document.getElementById('edit-handler-id').value, 10) || getUserId();

    axios.post(
        `${API_BASE}/api/work-order/${orderId}/assign`,
        { handler_id: handlerId },
        { headers: authHeaders() }
    )
        .then(() => {
            alert("✅ 接单成功！");
            cancelOrderEdit();
        })
        .catch(err => {
            console.error(err);
            alert("接单失败，请检查后端接口或 Token");
        });
}

// 保存处置并归档
function submitOrderEdit() {
    const orderId = document.getElementById('edit-order-id').innerText;
    const handlerId = parseInt(document.getElementById('edit-handler-id').value, 10) || getUserId();
    const handleContent = document.getElementById('edit-handle-content').value.trim();
    const handleTimeVal = document.getElementById('edit-handle-time')?.value;

    if (!handleContent) {
        alert("处置记录不能为空！");
        return;
    }

    // datetime-local 转 ISO 字符串发给后端
    const handleTime = handleTimeVal ? new Date(handleTimeVal).toISOString() : new Date().toISOString();

    const headers = authHeaders();
    const order = ordersMap[orderId];
    const status = order ? (order.status || order.order_status) : '';

    let chain = Promise.resolve();

    // 待派单：先接单
    if (status === 'pending') {
        chain = chain.then(() =>
            axios.post(
                `${API_BASE}/api/work-order/${orderId}/assign`,
                { handler_id: handlerId },
                { headers }
            )
        );
    }

    chain
        // 提交处置人、处置时间、处置记录
        .then(() =>
            axios.post(
                `${API_BASE}/api/work-order/${orderId}/handle`,
                {
                    handle_content: handleContent,
                    handler_id: handlerId,
                    handle_time: handleTime
                },
                { headers }
            )
        )
        // 再归档（如果还没归档）
        .then(() => {
            if (status !== 'archived') {
                return axios.post(
                    `${API_BASE}/api/work-order/${orderId}/archive`,
                    {},
                    { headers }
                );
            }
            return Promise.resolve();
        })
        .then(() => {
            alert("✅ 处置信息已保存并归档，家属端已同步处置人和处置时间！");
            cancelOrderEdit();
        })
        .catch(err => {
            console.error(err);
            const msg = err.response?.data?.msg || '保存失败，请检查后端 HandleReq 是否已支持 handler_id / handle_time';
            alert(msg);
        });
}

// 删除工单
function deleteOrder(orderId) {
    if (!confirm(`确定要彻底删除工单 #${orderId} 吗？删除后不可恢复！`)) return;

    axios.delete(`${API_BASE}/api/work-order/${orderId}`, { headers: authHeaders() })
        .then(() => {
            alert("✅ 删除成功！");
            loadOrders();
        })
        .catch(err => {
            console.error(err);
            alert("❌ 删除失败！请确认后端已实现 DELETE /api/work-order/{id} 接口。");
        });
}

// ================== 3. AI 监控面板 ==================
function loadDashboard() {
    const chartDom = document.getElementById('echart-pie');
    const streamBox = document.getElementById('alert-stream');
    if (!chartDom || !streamBox) return;

    const old = echarts.getInstanceByDom(chartDom);
    if (old) old.dispose();
    const myChart = echarts.init(chartDom);

    const token = getToken();
    if (!token || token === 'undefined') {
        streamBox.innerHTML = '<div class="text-danger p-3">未检测到登录状态，请先登录。</div>';
        return;
    }

    axios.get(`${API_BASE}/api/alert?page=1&size=50`, { headers: authHeaders() })
        .then(res => {
            const data = res.data.data;
            let alerts = Array.isArray(data) ? data : (data.items || []);
            renderDashboard(alerts, streamBox, myChart);
        })
        .catch(err => {
            console.warn("后端接口返回异常，启用演示兜底假数据！", err);
            const mockAlerts = [
                { alert_type: 'fall', elder_id: 1, is_handled: 0, create_time: '2026-11-10T12:30:00', screenshot_path: 'stream/CAM-001/test.jpg' },
                { alert_type: 'sos', elder_id: 2, is_handled: 1, create_time: '2026-11-10T11:45:00' },
                { alert_type: 'static', elder_id: 1, is_handled: 0, create_time: '2026-11-10T10:20:00' },
                { alert_type: 'fall', elder_id: 3, is_handled: 1, create_time: '2026-11-09T16:00:00' }
            ];
            renderDashboard(mockAlerts, streamBox, myChart);
        });
}

function renderDashboard(alerts, streamBox, myChart) {
    streamBox.innerHTML = '';

    if (alerts.length === 0) {
        streamBox.innerHTML = '<div class="text-center text-muted mt-3">暂无告警记录</div>';
    } else {
        alerts.slice(0, 10).forEach(alert => {
            const isFall = alert.alert_type === 'fall';
            const typeStr = isFall ? '跌倒' : (alert.alert_type === 'sos' ? '求助' : '静止');
            const color = isFall ? 'danger' : (alert.alert_type === 'sos' ? 'warning' : 'info');
            const timeStr = alert.create_time ? alert.create_time.replace('T', ' ').substring(0, 19) : '刚刚';

            const shotUrl = alert.screenshot_url || (alert.screenshot_path ? `/static/${alert.screenshot_path}` : '');
            const imgBtn = shotUrl
                ? `<a href="${shotUrl}" target="_blank" class="btn btn-sm btn-outline-dark mt-2">📸 查看AI抓拍</a>`
                : '';

            streamBox.innerHTML += `
                <div class="alert alert-${color} py-2 mb-2 shadow-sm">
                    <div class="d-flex justify-content-between">
                        <strong>🚨 ${typeStr}告警</strong>
                        <small>${timeStr}</small>
                    </div>
                    <div class="small mt-1">
                        老人ID: ${alert.elder_id} |
                        状态: ${alert.is_handled == 1 ? '<span class="text-success">已处置</span>' : '<span class="text-danger">未处置</span>'}
                    </div>
                    ${alert.handled_by ? `<div class="small">处置人ID: ${alert.handled_by}</div>` : ''}
                    ${alert.handle_time ? `<div class="small">处置时间: ${alert.handle_time.replace('T', ' ').substring(0, 19)}</div>` : ''}
                    ${imgBtn}
                </div>
            `;
        });
    }

    let countFall = 0, countSos = 0, countStatic = 0;
    alerts.forEach(a => {
        if (a.alert_type === 'fall') countFall++;
        else if (a.alert_type === 'sos') countSos++;
        else if (a.alert_type === 'static') countStatic++;
    });

    const option = {
        tooltip: { trigger: 'item' },
        legend: { top: '5%', left: 'center' },
        series: [{
            name: '告警类型',
            type: 'pie',
            radius: ['40%', '70%'],
            data: [
                { value: countFall, name: '跌倒 (Fall)', itemStyle: { color: '#5470c6' } },
                { value: countSos, name: '一键求助 (SOS)', itemStyle: { color: '#fac858' } },
                { value: countStatic, name: '静止 (Static)', itemStyle: { color: '#91cc75' } }
            ]
        }]
    };
    myChart.setOption(option);
}