const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const XLSX = require('xlsx');

// ============================================================
// 配置区
// ============================================================
const BASE_URL = 'sso.geiwohuo.com';
const COOKIE_FILE = path.join(os.tmpdir(), 'shein-cookie.txt');
const CDP_PORT = 9222; // Chrome 调试端口

// 商品层次筛选值（采购: 新款=27, 新款A=28, 备货款A=36; 生产: 特殊在售层级=11）
const GOODS_LEVELS = ['27', '28', '36', '11'];

// 并发控制：同时请求 UV 的数量
const CONCURRENCY = 5;

// 输出目录：按月份/周归档
function getOutputDir(baseDir) {
  const now = new Date();
  const month = now.getMonth() + 1;
  const weekOfMonth = Math.ceil(now.getDate() / 7);
  const weekNames = ['一','二','三','四','五'];
  const monthDir = `${month}月份`;
  const weekDir = `${month}月第${weekNames[weekOfMonth - 1]}个星期`;
  const dir = path.join(baseDir, monthDir, weekDir);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const defaultOutput = path.join(os.homedir(), 'Desktop', '工作台', '电商', 'SHEIN商品流量');
const OUTPUT_DIR = getOutputDir(process.argv[2] || defaultOutput);

// ============================================================
// Cookie 自动获取（通过 Chrome DevTools Protocol）
// ============================================================
let _cachedCookie = null;

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

async function getCookieFromChrome() {
  const { WebSocket } = require('ws');

  // 1. 获取浏览器级 WebSocket 地址（不跟 MCP 冲突）
  const versionJson = await httpGet(`http://127.0.0.1:${CDP_PORT}/json/version`);
  const { webSocketDebuggerUrl } = JSON.parse(versionJson);
  if (!webSocketDebuggerUrl) throw new Error('无法获取 Chrome WebSocket 地址');

  // 2. 连接并获取 cookie（一次性流程）
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(webSocketDebuggerUrl);
    const timeout = setTimeout(() => { ws.close(); reject(new Error('CDP timeout')); }, 8000);

    ws.on('error', (e) => { clearTimeout(timeout); reject(e); });

    ws.on('open', () => {
      ws.send(JSON.stringify({ id: 1, method: 'Storage.getCookies' }));
    });

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id !== 1) return;
      clearTimeout(timeout);
      ws.close();

      if (msg.error) return reject(new Error(msg.error.message));

      const cookies = (msg.result?.cookies || []).filter(c =>
        c.domain.includes('geiwohuo.com')
      );

      if (cookies.length === 0) {
        return reject(new Error('Chrome 中没有 SHEIN 登录 cookie，请先登录'));
      }

      resolve(cookies.map(c => `${c.name}=${c.value}`).join('; '));
    });
  });
}

async function getCookie() {
  if (_cachedCookie) return _cachedCookie;

  // 优先从 Chrome 自动获取
  try {
    console.log('🔑 从 Chrome 自动获取 cookie...');
    _cachedCookie = await getCookieFromChrome();
    // 同步写入 cookie.txt 作为备份
    fs.writeFileSync(COOKIE_FILE, _cachedCookie);
    console.log('✅ Cookie 获取成功（已同步到 cookie.txt）\n');
    return _cachedCookie;
  } catch (e) {
    console.log(`⚠️  Chrome 自动获取失败 (${e.message})，尝试读 cookie.txt...`);
  }

  // 降级：读 cookie.txt
  if (!fs.existsSync(COOKIE_FILE)) {
    console.error('❌ 找不到 cookie.txt，且无法从 Chrome 获取');
    console.error('请确保 Chrome 已打开 SHEIN 页面，或手动复制 cookie 到 cookie.txt');
    process.exit(1);
  }
  _cachedCookie = fs.readFileSync(COOKIE_FILE, 'utf-8').trim();
  console.log('✅ 从 cookie.txt 读取成功\n');
  return _cachedCookie;
}

// ============================================================
// 工具函数
// ============================================================
async function post(apiPath, body) {
  const cookie = await getCookie();
  const data = JSON.stringify(body);

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: BASE_URL,
      port: 443,
      path: apiPath,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Accept': 'application/json',
        'Cookie': cookie,
        'Content-Length': Buffer.byteLength(data),
      },
    }, (res) => {
      let chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        try {
          const json = JSON.parse(Buffer.concat(chunks).toString());
          resolve(json);
        } catch (e) {
          reject(new Error(`JSON 解析失败: ${e.message}`));
        }
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

// 并发控制器
async function parallelLimit(tasks, limit) {
  const results = [];
  let idx = 0;
  async function worker() {
    while (idx < tasks.length) {
      const i = idx++;
      results[i] = await tasks[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, () => worker()));
  return results;
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ============================================================
// API 调用
// ============================================================

// 1. 获取 SKC 列表（分页）
async function fetchAllSkcs() {
  const pageSize = 50;
  let pageNo = 1;
  let allSkcs = [];
  let total = 0;

  console.log('📦 开始拉取 SKC 列表...');

  while (true) {
    const body = {
      pageNo,
      pageSize,
      mallStatus: [1],
      imageProcessParam: '300x400',
      supplierName: '',
      merchantCodeList: [],
      organizationList: [],
      goodsLevel: GOODS_LEVELS,
    };

    let res;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        res = await post('/spss-api/supplier/goods/table/skcList', body);
        break;
      } catch (err) {
        if (attempt === 3) throw err;
        console.log(`  ⚠️ 第 ${pageNo} 页请求失败，重试 (${attempt}/3)...`);
        await sleep(1000 * attempt);
      }
    }

    if (res.code !== '0') {
      throw new Error(`skcList 请求失败: ${res.msg} (code=${res.code})`);
    }

    total = parseInt(res.info.count, 10);
    const list = res.info.list || [];
    allSkcs = allSkcs.concat(list);
    console.log(`  第 ${pageNo} 页: ${list.length} 条 (累计 ${allSkcs.length}/${total})`);

    if (allSkcs.length >= total || list.length === 0) break;
    pageNo++;
    await sleep(300); // 防止请求过快
  }

  console.log(`✅ SKC 列表拉取完成: ${allSkcs.length} 条\n`);
  return allSkcs;
}

// 2. 获取单个 SKC 的昨日 UV 数据（带重试）
async function fetchSkcUV(goodsSkcId, retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await post('/spss-api/supplier/goods/table/getSkcUV', {
        dateType: '1',
        goodsSkcId: String(goodsSkcId),
      });
      if (res.code !== '0' || !res.info) {
        return null;
      }
      return res.info;
    } catch (err) {
      if (attempt < retries) {
        await sleep(500 * attempt); // 递增等待
        continue;
      }
      console.warn(`  ⚠️ SKC ${goodsSkcId} UV 获取失败: ${err.message}`);
      return null;
    }
  }
}

// 3. 批量获取所有 SKC 的 UV 数据
async function fetchAllUV(skcs) {
  console.log(`📊 开始拉取 ${skcs.length} 个 SKC 的昨日流量数据 (并发=${CONCURRENCY})...`);

  let done = 0;
  const tasks = skcs.map((skc) => async () => {
    const uv = await fetchSkcUV(skc.goodsSkcId);
    done++;
    if (done % 20 === 0 || done === skcs.length) {
      console.log(`  进度: ${done}/${skcs.length}`);
    }
    await sleep(200); // 节流
    return { skc, uv };
  });

  const results = await parallelLimit(tasks, CONCURRENCY);
  console.log(`✅ 流量数据拉取完成\n`);
  return results;
}

// ============================================================
// 数据处理
// ============================================================

function buildDetailRows(results) {
  const rows = results.map(({ skc, uv }) => {
    const uvVal = uv ? Number(uv.goodsUv) || 0 : 0;
    const clickRate = uv ? Number(uv.clickRate) || 0 : 0;
    return {
      SKC编号: skc.skc,
      分类: skc.skcCategoryName || '',
      系列: skc.seriesName || '',
      商品层次: skc.goodsLevel || '',
      款式类型: ['新款', '新款A'].includes(skc.goodsLevel) ? '新款' : '老款',
      访客数UV: uvVal,
      曝光UV: uv ? Number(uv.exposeUv) || 0 : 0,
      点击UV: uv ? Number(uv.clickUv) || 0 : 0,
      点击率: clickRate,
      加车UV: uv ? Number(uv.cartUv) || 0 : 0,
      加车率: uv ? Number(uv.cartRate) || 0 : 0,
      购买人数: uv ? Number(uv.buyingUserCnt) || 0 : 0,
      转化率: uv ? Number(uv.convertRate) || 0 : 0,
      '曝光流量=访客数UV/点击率': clickRate > 0 ? uvVal / clickRate : 0,
    };
  });

  // 按「系列+分类」分组，组内按曝光流量降序，打档位标签
  const groupMap = {};
  for (const row of rows) {
    const key = `${row.系列 || '(空)'}|||${row.分类 || '(空)'}`;
    if (!groupMap[key]) groupMap[key] = [];
    groupMap[key].push(row);
  }

  const sorted = [];
  for (const [, items] of Object.entries(groupMap)) {
    items.sort((a, b) => b['曝光流量=访客数UV/点击率'] - a['曝光流量=访客数UV/点击率']);
    const n = items.length;
    const top20 = Math.max(1, Math.floor(n * 0.2));
    const top50 = Math.max(top20 + 1, Math.floor(n * 0.5));
    items.forEach((row, i) => {
      if (i < top20) row.曝光档位 = '前20%';
      else if (i < top50) row.曝光档位 = '20%-50%';
      else row.曝光档位 = '后50%';
    });
    sorted.push(...items);
  }

  return sorted;
}

function calcAvg(items, metric) {
  const values = items.map(r => r[metric]).filter(v => typeof v === 'number');
  return values.length > 0
    ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10000) / 10000
    : 0;
}

const METRICS = ['访客数UV', '曝光UV', '点击UV', '点击率', '加车UV', '加车率', '购买人数', '转化率', '曝光流量=访客数UV/点击率'];

function groupAndAverage(rows, groupKey) {
  const groups = {};
  for (const row of rows) {
    const key = row[groupKey] || '(空)';
    if (!groups[key]) groups[key] = [];
    groups[key].push(row);
  }

  const summaryRows = [];
  for (const [key, items] of Object.entries(groups)) {
    const row = { [groupKey]: key, SKC数量: items.length };
    for (const m of METRICS) row[`${m}(均值)`] = calcAvg(items, m);
    summaryRows.push(row);
  }

  summaryRows.sort((a, b) => b.SKC数量 - a.SKC数量);
  return summaryRows;
}

// 按系列+分类+曝光档位汇总
function seriesTierSummary(rows) {
  const groups = {};
  for (const row of rows) {
    const key = `${row.系列 || '(空)'}|||${row.分类 || '(空)'}|||${row.曝光档位}`;
    if (!groups[key]) groups[key] = [];
    groups[key].push(row);
  }

  const summaryRows = [];
  for (const [key, items] of Object.entries(groups)) {
    const [series, category, tier] = key.split('|||');
    const row = { 系列: series, 分类: category, 曝光档位: tier, SKC数量: items.length };
    for (const m of METRICS) row[`${m}(均值)`] = calcAvg(items, m);
    summaryRows.push(row);
  }

  // 按系列+分类排序，同组内按 前20% > 20%-50% > 后50%
  const tierOrder = { '前20%': 0, '20%-50%': 1, '后50%': 2 };
  summaryRows.sort((a, b) => {
    if (a.系列 !== b.系列) return a.系列.localeCompare(b.系列);
    if (a.分类 !== b.分类) return a.分类.localeCompare(b.分类);
    return (tierOrder[a.曝光档位] || 0) - (tierOrder[b.曝光档位] || 0);
  });

  return summaryRows;
}

// ============================================================
// Excel 输出
// ============================================================

function addSheet(wb, name, data, colWidths) {
  const ws = XLSX.utils.json_to_sheet(data);
  ws['!cols'] = colWidths;
  XLSX.utils.book_append_sheet(wb, ws, name);
}

function writeExcel(detailRows, categorySummary, seriesSummary, tierSummary) {
  const wb = XLSX.utils.book_new();

  // Sheet 1: 明细（已按系列分组+曝光流量降序+档位标签）
  const ws1 = XLSX.utils.json_to_sheet(detailRows);
  ws1['!cols'] = [
    { wch: 25 }, // SKC编号
    { wch: 15 }, // 分类
    { wch: 20 }, // 系列
    { wch: 10 }, // 商品层次
    { wch: 8 },  // 款式类型
    { wch: 10 }, // 访客数UV
    { wch: 10 }, // 曝光UV
    { wch: 10 }, // 点击UV
    { wch: 10 }, // 点击率
    { wch: 10 }, // 加车UV
    { wch: 10 }, // 加车率
    { wch: 10 }, // 购买人数
    { wch: 10 }, // 转化率
    { wch: 22 }, // 曝光流量
    { wch: 10 }, // 曝光档位
  ];
  XLSX.utils.book_append_sheet(wb, ws1, 'SKC明细');

  // 按款式类型拆分数据
  const newRows = detailRows.filter(r => r.款式类型 === '新款');
  const oldRows = detailRows.filter(r => r.款式类型 === '老款');

  const catCols = [{ wch: 20 }, { wch: 8 }, ...Array(9).fill({ wch: 14 })];
  const serCols = [{ wch: 25 }, { wch: 8 }, ...Array(9).fill({ wch: 14 })];
  const tierCols = [{ wch: 25 }, { wch: 18 }, { wch: 10 }, { wch: 8 }, ...Array(9).fill({ wch: 14 })];

  // 全量汇总
  addSheet(wb, '按分类汇总', categorySummary, catCols);
  addSheet(wb, '按系列汇总', seriesSummary, serCols);
  addSheet(wb, '分档汇总', tierSummary, tierCols);

  // 新款汇总
  addSheet(wb, '新款-按分类', groupAndAverage(newRows, '分类'), catCols);
  addSheet(wb, '新款-按系列', groupAndAverage(newRows, '系列'), serCols);
  addSheet(wb, '新款-分档', seriesTierSummary(newRows), tierCols);

  // 老款汇总
  addSheet(wb, '老款-按分类', groupAndAverage(oldRows, '分类'), catCols);
  addSheet(wb, '老款-按系列', groupAndAverage(oldRows, '系列'), serCols);
  addSheet(wb, '老款-分档', seriesTierSummary(oldRows), tierCols);

  // 文件名带日期
  const today = new Date().toISOString().slice(0, 10);
  const filename = `SHEIN商品流量_${today}.xlsx`;
  const filepath = path.join(OUTPUT_DIR, filename);
  XLSX.writeFile(wb, filepath);
  console.log(`📄 Excel 已保存: ${filepath}`);
  return filepath;
}

// ============================================================
// 主流程
// ============================================================

async function main() {
  console.log('=== SHEIN 商品流量数据提取 ===');
  console.log(`筛选: 商品层次 = 新款(27) + 新款A(28) + 备货款A(36) + 特殊在售层级(11)\n`);

  // 1. 拉 SKC 列表
  const skcs = await fetchAllSkcs();

  // 2. 拉每个 SKC 的昨日流量
  const results = await fetchAllUV(skcs);

  // 3. 构建明细
  const detailRows = buildDetailRows(results);
  console.log(`明细行数: ${detailRows.length}`);

  // 4. 汇总
  const categorySummary = groupAndAverage(detailRows, '分类');
  const seriesSummary = groupAndAverage(detailRows, '系列');
  const tierSummary = seriesTierSummary(detailRows);
  console.log(`分类分组: ${categorySummary.length} 组`);
  console.log(`系列分组: ${seriesSummary.length} 组`);
  console.log(`系列×档位分组: ${tierSummary.length} 组\n`);

  // 5. 输出 Excel
  writeExcel(detailRows, categorySummary, seriesSummary, tierSummary);

  console.log('\n✅ 完成!');
}

main().catch(err => {
  console.error('❌ 执行失败:', err.message);
  process.exit(1);
});
