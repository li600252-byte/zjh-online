# 🃏 皇家炸金花 · 手机端联网对战版

零外部依赖的 **手机优先（Mobile-First H5 / PWA）** 实时联网炸金花游戏，基于原生 Node.js + RFC 6455 WebSocket 构建。安卓 / iOS 浏览器及微信内打开链接即玩，支持同 Wi-Fi 扫码局域网联机，也可一键部署到公网云服务器随时与好友开黑。

## 核心特色

- **手机端极致体验（H5 / PWA）**：竖屏单手触控布局、安全区适配、3D 翻牌动画、筹码飞行动画、圆形回合倒计时、合成音效，支持「添加到主屏幕」全屏游玩。
- **好友房 + 大厅 + AI 机器人**：
  - 6 位数字房号 / 邀请链接 / **离线自动生成二维码**（局域网无外网也能扫码直连）。
  - 公开大厅列表与私密好友房可切换。
  - 房主可随时添加多性格 AI 机器人凑桌，单人也能秒开一局。
- **经典标准炸金花规则（开房可自定义）**：
  - 牌型：`豹子 > 同花顺 > 金花 > 顺子 > 对子 > 散牌`（Q-K-A 最大，A-2-3 为最小顺子）。
  - 可开关 **「235 吃豹子」**（不同花色 2-3-5 遇豹子反杀获胜）。
  - 支持 **闷牌 / 看牌（双倍下注）**、**跟注 / 多档加注**、**指定对手比牌（同牌主动方判负）**、**孤注一掷（全押）**、**满轮强制全员开牌**、**弃牌胜出可选亮牌炫耀**。
  - 可自定义底注、封顶倍数、最大轮数、初始筹码、允许比牌轮次、人数上限（2–6 人）。
- **防作弊与断线重连**：服务端统一洗牌发牌，未看牌前与对手手牌绝不下发给客户端；手机锁屏或切微信后自动重连恢复牌局。

---

## 快速启动

环境要求：**Node.js >= 18**（无需 `npm install` 安装任何依赖！）

```bash
npm start
```

启动后终端会打印本机访问地址与局域网 Wi-Fi 地址，例如：

```text
  本机访问:   http://localhost:3000
  手机局域网: http://192.168.1.105:3000
```

---

## 手机端联机方式

### 方式一：同 Wi-Fi 局域网联机（最简单）
1. 确保电脑与所有好友的手机连接在**同一个 Wi-Fi** 下。
2. 电脑运行 `npm start`，在浏览器打开 `http://localhost:3000`。
3. 点击大厅的 **「扫码加入」** 或房间内的 **「邀请好友」**，手机直接用相机/微信扫码即可进入对应房间！
   > 如手机无法打开局域网地址，请在 Windows 防火墙中允许 Node.js / TCP 3000 端口的专用网络访问。

### 方式二：远程好友公网联机（无需买服务器）
- **一键部署到 Render（免费永久 HTTPS + WebSocket）**：
  点击直达部署：https://render.com/deploy?repo=https://github.com/li600252-byte/zjh-online （用 GitHub 登录后点 Apply，约 1 分钟生成永久 `https://*.onrender.com` 网址）。
- **部署到 Zeabur（推荐国内手机直连，支持亚洲节点）**：打开 https://zeabur.com 用 GitHub 登录，新建项目导入本仓库 `zjh-online`，自动识别 `Dockerfile` 部署并绑定免费域名。
- **临时内网穿透**：电脑启动 `npm start` 后，运行 Cloudflare Tunnel 即可获得临时公网 HTTPS 链接发给好友：
  ```bash
  cloudflared tunnel --url http://localhost:3000
  ```

---

## 运行自动化测试

```bash
npm test
```

## 项目结构

```text
├── server/
│   ├── index.js               # HTTP 静态服务、健康检查/局域网信息 API、WS 入口
│   ├── wsServer.js            # 零依赖 RFC 6455 WebSocket 服务端与心跳保活
│   └── game/
│       ├── constants.js       # 牌型常量、默认规则、AI 性格预设
│       ├── handEvaluator.js   # 加密洗牌、牌型判定、235 吃豹子与多方比牌
│       ├── botAI.js           # 多风格 AI 机器人决策引擎
│       └── roomManager.js     # 房间状态机、下注/比牌/全押/重连/聊天管理
├── public/
│   ├── index.html             # 手机端 SPA 主页面
│   ├── manifest.json          # PWA 清单
│   ├── icon.svg               # PWA 图标
│   ├── css/style.css          # 暗绿鎏金赌场风格与移动端适配样式
│   └── js/
│       ├── qrcode.js          # 离线标准 QR 二维码生成器
│       ├── audio.js           # Web Audio API 合成牌桌音效
│       ├── cards.js           # 扑克牌渲染组件
│       ├── network.js         # 自动重连 WebSocket 客户端
│       └── app.js             # 大厅、牌桌渲染与触控交互控制器
└── tests/
    └── game.test.js           # 牌型、二维码、WebSocket 与完整对局自动化测试
```
