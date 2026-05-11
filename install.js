const fs = require('fs');
const path = require('path');
const os = require('os');

const home = os.homedir();
const projectDir = __dirname;

console.log('==============================');
console.log('  SHEIN 商品流量 - 安装');
console.log('==============================\n');

// 1. 检查浏览器
const browserPaths = [
  { path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', name: 'Chrome' },
  { path: path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'), name: 'Chrome' },
  { path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', name: 'Edge' },
  { path: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', name: 'Edge' },
];

let browser = null;
for (const b of browserPaths) {
  if (fs.existsSync(b.path)) {
    browser = b;
    break;
  }
}

if (!browser) {
  console.log('× 未检测到 Chrome 或 Edge');
  process.exit(1);
}
console.log(`√ 检测到 ${browser.name}`);

// 2. 创建工作台目录
const workDir = path.join(home, 'Desktop', '工作台', '电商', 'SHEIN商品流量');
fs.mkdirSync(workDir, { recursive: true });
console.log('√ 工作台目录已创建');

// 3. 创建启动调试浏览器脚本（纯 ASCII）
const debugBat = path.join(workDir, '启动调试浏览器.bat');
fs.writeFileSync(debugBat, [
  '@echo off',
  `start "" "${browser.path}" --remote-debugging-port=9222 --user-data-dir="${path.join(home, '.chrome-debug-profile')}" --no-first-run --no-default-browser-check "https://sso.geiwohuo.com"`,
].join('\r\n'), 'utf8');
console.log(`√ 调试浏览器启动脚本已创建（使用 ${browser.name}）`);

// 4. 创建一键运行脚本（纯 ASCII，无中文）
const runBat = path.join(workDir, 'SHEIN商品流量.bat');
fs.writeFileSync(runBat, [
  '@echo off',
  'chcp 65001 >nul',
  `cd /d "${projectDir}"`,
  'git pull --ff-only >nul 2>&1',
  'node extract.js',
  'echo.',
  'pause',
].join('\r\n'), 'utf8');
console.log('√ 运行脚本已创建');

// 完成
console.log('\n==============================');
console.log('  √ 安装完成！');
console.log('==============================\n');
console.log('还差最后一步（只需做一次）：');
console.log(`  1. 双击 桌面\\工作台\\电商\\SHEIN商品流量\\启动调试浏览器.bat`);
console.log('  2. 在弹出的浏览器里登录 SHEIN 供应商系统\n');
console.log('之后每次使用：');
console.log('  双击 桌面\\工作台\\电商\\SHEIN商品流量\\SHEIN商品流量.bat');
console.log('  报告自动保存到同目录下（按月/周归档）\n');
