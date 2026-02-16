const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const https = require('https');  // 用于获取授时中心时间

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// 存储在线用户: socket.id -> { nickname, id }
const users = new Map();
// 存储历史弹幕
let messages = [];

// 北京时间偏移量 (相对于服务器本地时间)
let beijingTimeOffset = 0;

/**
 * 从淘宝API获取权威北京时间
 * 淘宝API返回: {"data":{"t":"1742357041000"},"ret":["SUCCESS::调用成功"]}
 * 返回的 t 是自1970-01-01 00:00:00以来的毫秒数
 */
function fetchBeijingTime() {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'api.m.taobao.com',
      path: '/rest/api3.do?api=mtop.common.getTimestamp',
      method: 'GET',
      timeout: 5000
    };
    const req = https.get(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.ret && json.ret[0].startsWith('SUCCESS')) {
            const timestamp = parseInt(json.data.t, 10); // 毫秒
            resolve(timestamp);
          } else {
            reject(new Error('API返回失败'));
          }
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('请求超时'));
    });
    req.end();
  });
}

// 同步北京时间，计算偏移量
async function syncBeijingTime() {
  try {
    const beijingTime = await fetchBeijingTime(); // 毫秒
    const serverTime = Date.now();
    beijingTimeOffset = beijingTime - serverTime;
    console.log(`[时间同步] 北京时间: ${new Date(beijingTime).toLocaleString('zh-CN')} | 偏移: ${beijingTimeOffset}ms`);
  } catch (err) {
    console.error('[时间同步] 失败，使用本地时间作为备用:', err.message);
    beijingTimeOffset = 0; // 备用为0，即使用服务器本地时间
  }
}

// 启动时立即同步一次，然后每小时同步一次
syncBeijingTime();
setInterval(syncBeijingTime, 60 * 60 * 1000); // 每小时同步

io.on('connection', (socket) => {
  console.log('新用户连接:', socket.id);

  // 发送当前时间偏移量给客户端
  socket.emit('time offset', beijingTimeOffset);

  // 为新用户分配临时昵称
  const defaultName = `用户${socket.id.substr(0, 4)}`;
  users.set(socket.id, { nickname: defaultName, id: socket.id });
  broadcastUsers();

  // 发送历史弹幕
  socket.emit('history', messages);

  // 监听昵称设置
  socket.on('set nickname', (desiredName) => {
    if (!desiredName || desiredName.trim() === '') return;

    let finalName = desiredName.trim();
    const existingNames = new Set([...users.values()].map(u => u.nickname));

    // 处理重名：添加数字后缀
    let counter = 1;
    while (existingNames.has(finalName)) {
      finalName = `${desiredName.trim()}${counter}`;
      counter++;
    }

    users.set(socket.id, { nickname: finalName, id: socket.id });
    broadcastUsers();
  });

  // 监听弹幕消息
  socket.on('chat message', (msg) => {
    const user = users.get(socket.id);
    const safeMsg = msg.replace(/[&<>"]/g, function(m) {
      if (m === '&') return '&amp;';
      if (m === '<') return '&lt;';
      if (m === '>') return '&gt;';
      if (m === '"') return '&quot;';
      return m;
    });
    const message = {
      id: Date.now() + Math.random(),
      text: safeMsg,
      timestamp: new Date().toLocaleTimeString(),
      user: user ? user.nickname : socket.id.substr(0, 4)
    };
    messages.push(message);
    if (messages.length > 50) messages.shift();
    io.emit('chat message', message);
  });

  socket.on('disconnect', () => {
    users.delete(socket.id);
    broadcastUsers();
    console.log('用户断开:', socket.id);
  });
});

// 广播在线用户列表
function broadcastUsers() {
  const userList = [...users.values()].map(u => ({
    nickname: u.nickname,
    id: u.id
  }));
  io.emit('users', userList);
}

const PORT = 3000;
server.listen(PORT, () => {
  console.log(`服务器运行在 http://localhost:${PORT}`);
  console.log(`局域网访问请使用本机IP地址，例如 http://192.168.x.x:${PORT}`);
});