// ================== 足球球星抽卡 · 游戏逻辑 v2 ==================
// 依赖 players.js 提供 window.PLAYERS

const STORAGE_KEY = 'football-card-game-v3';
const LEGACY_KEYS = ['football-card-game-v2'];

// ---------- 常量配置 ----------
const RARITY_POINTS = { N: 1, R: 2, SR: 5, SSR: 10, UR: 20 };
const PROGRESS_PER_LEVEL = 10;

// 免费补给（毫秒），最多可存 max 次
const SUPPLY = {
  basic: { interval: 5 * 60 * 1000, amount: 10, max: 2 },
  top:   { interval: 10 * 60 * 1000, amount: 10, max: 2 },
};

// 卡池概率
const RATES = {
  basic:  { N: 0.445, R: 0.35, SR: 0.15, SSR: 0.05, UR: 0.005 },
  top:    { SR: 0.60, SSR: 0.35, UR: 0.05 },
  legend: { SR: 0.15, SSR: 0.35, UR: 0.50 },
};

// 升级奖励用联赛（五大联赛）
const REWARD_LEAGUES = ['Premier League', 'La Liga', 'Bundesliga', 'Serie A', 'Ligue 1'];
// 升级奖励用国家队（欧美强队）
const REWARD_NATIONS = ['Brazil', 'Argentina', 'France', 'England', 'Spain',
  'Germany', 'Italy', 'Portugal', 'Netherlands', 'Belgium', 'Croatia', 'Uruguay'];

// 卡包展示信息
const PACK_META = {
  basic:  { name: '综合卡包', icon: '⚽', desc: '全部现役球员' },
  top:    { name: '顶级球员卡包', icon: '🏆', desc: '仅 SR / SSR / UR' },
  legend: { name: '传奇卡包', icon: '👑', desc: '历史传奇 · 保底 SR+' },
  mixed:  { name: '混合卡包', icon: '✨', desc: '每抽 10% 概率出传奇' },
};

// ---------- 状态 ----------
let state = {
  level: 1,
  progress: 0,
  totalDraws: 0,
  maxNStreak: 0,
  nStreak: 0,
  collected: [],
  collectedAt: {},
  favorited: [],
  inventory: { basic: 0, top: 0, legend: 0, mixed: 0, league: {}, nation: {} },
  claims: { basic: 0, top: 0 },
  charges: { basic: 2, top: 2 },
  currentPack: null,
  currentCards: [],
  packIndex: 0,
};

// 稀有度规则：总评 88 及以上为 UR，传奇球员一律 UR
window.PLAYERS.forEach(p => {
  if (p.is_legend) { p.rarity = 'UR'; return; }
  const o = p.overall;
  p.rarity = o >= 88 ? 'UR' : o >= 85 ? 'SSR' : o >= 80 ? 'SR' : o >= 72 ? 'R' : 'N';
});

// 传奇球员照片（来自 Wikimedia Commons）
if (window.LEGEND_IMAGES) {
  window.PLAYERS.forEach(p => {
    if (p.is_legend && window.LEGEND_IMAGES[p.id]) p.image = window.LEGEND_IMAGES[p.id];
  });
}

let CARD_MAP = new Map();
let COLLECTION_VIEW = [];
let currentFilter = 'all';
let currentSSRFilter = 'all';
let DETAIL_CARD = null;
let tickTimer = null;

// ---------- 初始化索引 ----------
function buildIndex() {
  CARD_MAP = new Map();
  if (!window.PLAYERS) return;
  for (const p of window.PLAYERS) CARD_MAP.set(String(p.id), p);
}

// ---------- 卡池 ----------
function getPool(key, unownedOnly) {
  if (!window.PLAYERS) return [];
  let pool;
  if (key === 'basic') pool = window.PLAYERS.filter(p => !p.is_legend);
  else if (key === 'top') pool = window.PLAYERS.filter(p => !p.is_legend && ['SR', 'SSR', 'UR'].includes(p.rarity));
  else if (key === 'legend') pool = window.PLAYERS.filter(p => p.is_legend);
  else if (key === 'mixed') pool = window.PLAYERS;
  else if (key.startsWith('league:')) {
    const lg = key.slice(7);
    pool = window.PLAYERS.filter(p => !p.is_legend && p.league === lg);
  } else if (key.startsWith('nation:')) {
    const nt = key.slice(7);
    pool = window.PLAYERS.filter(p => !p.is_legend && p.nationality === nt);
  } else {
    pool = [];
  }
  // 已收录的卡不再进入卡池，保证抽到的卡永不重复
  if (unownedOnly && pool.length) {
    const owned = new Set(state.collected.map(String));
    pool = pool.filter(p => !owned.has(String(p.id)));
  }
  return pool;
}

// 按概率抽稀有度
function rollRarity(rates) {
  const r = Math.random();
  let cum = 0;
  for (const [rarity, rate] of Object.entries(rates)) {
    cum += rate;
    if (r < cum) return rarity;
  }
  return 'N';
}

// 从池中按概率抽一张
const RARITY_ORDER = ['N', 'R', 'SR', 'SSR', 'UR'];
function pickByRates(pool, rates) {
  if (!pool.length) return null;
  const rarity = rollRarity(rates);
  let candidates = pool.filter(p => p.rarity === rarity);
  // 该稀有度已无未收集卡牌时，优先在相邻稀有度中找替代
  if (!candidates.length) {
    const idx = RARITY_ORDER.indexOf(rarity);
    for (let d = 1; d < RARITY_ORDER.length && !candidates.length; d++) {
      for (const j of [idx - d, idx + d]) {
        if (j < 0 || j >= RARITY_ORDER.length) continue;
        candidates = pool.filter(p => p.rarity === RARITY_ORDER[j]);
        if (candidates.length) break;
      }
    }
  }
  if (!candidates.length) candidates = pool;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function drawOneFrom(key) {
  if (key === 'mixed') {
    if (Math.random() < 0.10) {
      const legend = pickByRates(getPool('legend', true), RATES.legend);
      if (legend) return legend;
    }
    return pickByRates(getPool('top', true), RATES.top);
  }
  if (key === 'top') return pickByRates(getPool('top', true), RATES.top);
  if (key === 'legend') return pickByRates(getPool('legend', true), RATES.legend);
  return pickByRates(getPool(key, true), RATES.basic);
}

// ---------- 卡包消耗 ----------
function packCount(key) {
  if (key.startsWith('league:')) return state.inventory.league[key.slice(7)] || 0;
  if (key.startsWith('nation:')) return state.inventory.nation[key.slice(7)] || 0;
  return state.inventory[key] || 0;
}
function addPack(key, amount) {
  if (key.startsWith('league:')) {
    const lg = key.slice(7);
    state.inventory.league[lg] = (state.inventory.league[lg] || 0) + amount;
  } else if (key.startsWith('nation:')) {
    const nt = key.slice(7);
    state.inventory.nation[nt] = (state.inventory.nation[nt] || 0) + amount;
  } else {
    state.inventory[key] = (state.inventory[key] || 0) + amount;
  }
}
function consumePack(key, amount) {
  if (key.startsWith('league:')) {
    const lg = key.slice(7);
    if ((state.inventory.league[lg] || 0) < amount) return false;
    state.inventory.league[lg] -= amount;
    if (state.inventory.league[lg] <= 0) delete state.inventory.league[lg];
    return true;
  }
  if (key.startsWith('nation:')) {
    const nt = key.slice(7);
    if ((state.inventory.nation[nt] || 0) < amount) return false;
    state.inventory.nation[nt] -= amount;
    if (state.inventory.nation[nt] <= 0) delete state.inventory.nation[nt];
    return true;
  }
  if ((state.inventory[key] || 0) < amount) return false;
  state.inventory[key] -= amount;
  if (state.inventory[key] <= 0) state.inventory[key] = 0;
  return true;
}

// ---------- 存储 ----------
function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
}
function loadState() {
  LEGACY_KEYS.forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    Object.assign(state, saved);
    state.inventory = Object.assign({ basic: 0, top: 0, legend: 0, mixed: 0, league: {}, nation: {} }, saved.inventory || {});
    state.claims = Object.assign({ basic: 0, top: 0 }, saved.claims || {});
    state.charges = Object.assign({ basic: 2, top: 2 }, saved.charges || {});
    // 清理已从卡池移除的旧卡 id，避免图鉴数量虚高
    state.collected = (state.collected || []).filter(id => CARD_MAP.has(String(id)));
    state.favorited = (state.favorited || []).filter(id => CARD_MAP.has(String(id)));
    if (!state.collectedAt || typeof state.collectedAt !== 'object') state.collectedAt = {};
  } catch (e) {}
}

// ---------- 等级与进度 ----------
function addProgress(card) {
  const pts = RARITY_POINTS[card.rarity] || 1;
  state.progress += pts;
  while (state.progress >= PROGRESS_PER_LEVEL) {
    state.progress -= PROGRESS_PER_LEVEL;
    state.level++;
    grantLevelReward();
  }
  updateLevelUI();
  renderPackList();
}

function grantLevelReward() {
  const lv = state.level;
  const got = [];

  // 基础奖励：每级都给一次随机卡包（五大联赛 / 国家队）
  if (Math.random() < 0.5) {
    const lg = REWARD_LEAGUES[Math.floor(Math.random() * REWARD_LEAGUES.length)];
    addPack('league:' + lg, 1);
    got.push(`「${lgLabel(lg)}卡包」×1 抽`);
  } else {
    const nt = REWARD_NATIONS[Math.floor(Math.random() * REWARD_NATIONS.length)];
    addPack('nation:' + nt, 1);
    got.push(`「${nationLabel(nt)}卡包」×1 抽`);
  }

  // 整十级追加：混合卡包
  if (lv % 10 === 0) {
    addPack('mixed', 1);
    got.push('「混合卡包」×1 抽（10% 传奇）');
  }

  // 每 50 级追加：传奇卡包
  if (lv % 50 === 0) {
    addPack('legend', 1);
    got.push('👑「传奇卡包」×1 抽');
  }

  showToast(`🎉 升到 Lv${lv}！获得 ${got.join(' + ')}`);
}

function updateLevelUI() {
  const el = document.getElementById('level');
  if (el) el.textContent = state.level;
  const bar = document.getElementById('levelProgress');
  if (bar) bar.style.width = (state.progress / PROGRESS_PER_LEVEL * 100) + '%';
  const txt = document.getElementById('levelProgressText');
  if (txt) txt.textContent = `${state.progress}/${PROGRESS_PER_LEVEL}`;
}

// 联赛 / 国家队中文名
const LEAGUE_LABELS = {
  'Premier League': '英超', 'La Liga': '西甲', 'Bundesliga': '德甲',
  'Serie A': '意甲', 'Ligue 1': '法甲',
  'Championship': '英冠', 'League One': '英甲', 'League Two': '英乙',
  'La Liga 2': '西乙', '2. Bundesliga': '德乙', '3. Liga': '德丙',
  'Ligue 2': '法乙', 'Serie B': '意乙',
  'Eredivisie': '荷甲', 'Primeira Liga': '葡超', 'Süper Lig': '土超',
  'Pro League': '比甲', 'Superliga': '丹超', 'Eliteserien': '挪超',
  'Allsvenskan': '瑞典超', 'Veikkausliiga': '芬超', 'Ekstraklasa': '波兰超',
  'Super League': '希腊超', 'První liga': '捷克甲', 'Nemzeti Bajnokság I': '匈牙利甲',
  'Hrvatska nogometna liga': '克罗地亚甲', 'Premyer Liqa': '阿塞拜疆超',
  'Major League Soccer': '美职联', 'K League 1': 'K联赛1',
  'A-League Men': '澳超', 'Série A': '巴甲', 'Liga Profesional de Fútbol': '阿甲',
  'Categoría Primera A': '哥伦比亚甲', 'Liga 1': '罗马尼亚甲', 'Liga I': '罗马尼亚甲',
  'Premier Division': '爱尔兰超', 'Premiership': '苏超',
  'División Profesional': '玻利维亚甲', 'División de Fútbol Profesional': '委内瑞拉甲',
  'Primera Division': '智利甲', 'Primera División': '甲级联赛',
  'Division': '其他联赛', 'nan': '未知联赛',
};
const NATION_LABELS = {
  'Brazil': '巴西', 'Argentina': '阿根廷', 'France': '法国', 'England': '英格兰',
  'Spain': '西班牙', 'Germany': '德国', 'Italy': '意大利', 'Portugal': '葡萄牙',
  'Netherlands': '荷兰', 'Belgium': '比利时', 'Croatia': '克罗地亚', 'Uruguay': '乌拉圭',
  'Afghanistan': '阿富汗', 'Albania': '阿尔巴尼亚', 'Algeria': '阿尔及利亚', 'Andorra': '安道尔',
  'Angola': '安哥拉', 'Antigua and Barbuda': '安提瓜和巴布达', 'Armenia': '亚美尼亚',
  'Australia': '澳大利亚', 'Austria': '奥地利', 'Azerbaijan': '阿塞拜疆',
  'Bangladesh': '孟加拉国', 'Barbados': '巴巴多斯', 'Belarus': '白俄罗斯',
  'Benin': '贝宁', 'Bermuda': '百慕大', 'Bolivia': '玻利维亚',
  'Bosnia and Herzegovina': '波黑', 'Bulgaria': '保加利亚', 'Burkina Faso': '布基纳法索',
  'Burundi': '布隆迪', 'Cabo Verde': '佛得角', 'Cameroon': '喀麦隆', 'Canada': '加拿大',
  'Central African Republic': '中非', 'Chad': '乍得', 'Chile': '智利',
  'China PR': '中国', 'Chinese Taipei': '中国台北', 'Colombia': '哥伦比亚',
  'Comoros': '科摩罗', 'Congo': '刚果', 'Congo DR': '刚果民主共和国',
  'Costa Rica': '哥斯达黎加', 'Cuba': '古巴', 'Curacao': '库拉索', 'Cyprus': '塞浦路斯',
  'Czechia': '捷克', "Côte d'Ivoire": '科特迪瓦', 'Denmark': '丹麦',
  'Dominican Republic': '多米尼加', 'Ecuador': '厄瓜多尔', 'Egypt': '埃及',
  'El Salvador': '萨尔瓦多', 'Equatorial Guinea': '赤道几内亚', 'Estonia': '爱沙尼亚',
  'Faroe Islands': '法罗群岛', 'Finland': '芬兰', 'Gabon': '加蓬', 'Gambia': '冈比亚',
  'Georgia': '格鲁吉亚', 'Ghana': '加纳', 'Gibraltar': '直布罗陀', 'Greece': '希腊',
  'Grenada': '格林纳达', 'Guatemala': '危地马拉', 'Guinea': '几内亚',
  'Guinea-Bissau': '几内亚比绍', 'Guyana': '圭亚那', 'Haiti': '海地',
  'Honduras': '洪都拉斯', 'Hong Kong': '中国香港', 'Hungary': '匈牙利',
  'Iceland': '冰岛', 'India': '印度', 'Indonesia': '印度尼西亚', 'Iran': '伊朗',
  'Iraq': '伊拉克', 'Israel': '以色列', 'Jamaica': '牙买加', 'Japan': '日本',
  'Jordan': '约旦', 'Kenya': '肯尼亚', 'Korea Republic': '韩国', 'Kosovo': '科索沃',
  'Latvia': '拉脱维亚', 'Lebanon': '黎巴嫩', 'Liberia': '利比里亚', 'Libya': '利比亚',
  'Liechtenstein': '列支敦士登', 'Lithuania': '立陶宛', 'Luxembourg': '卢森堡',
  'Madagascar': '马达加斯加', 'Malawi': '马拉维', 'Malaysia': '马来西亚', 'Mali': '马里',
  'Malta': '马耳他', 'Mauritania': '毛里塔尼亚', 'Mexico': '墨西哥', 'Moldova': '摩尔多瓦',
  'Montenegro': '黑山', 'Montserrat': '蒙特塞拉特', 'Morocco': '摩洛哥',
  'Mozambique': '莫桑比克', 'Namibia': '纳米比亚', 'New Caledonia': '新喀里多尼亚',
  'New Zealand': '新西兰', 'Niger': '尼日尔', 'Nigeria': '尼日利亚',
  'North Macedonia': '北马其顿', 'Northern Ireland': '北爱尔兰', 'Norway': '挪威',
  'Pakistan': '巴基斯坦', 'Palestine': '巴勒斯坦', 'Panama': '巴拿马', 'Paraguay': '巴拉圭',
  'Peru': '秘鲁', 'Philippines': '菲律宾', 'Poland': '波兰', 'Puerto Rico': '波多黎各',
  'Qatar': '卡塔尔', 'Republic of Ireland': '爱尔兰', 'Romania': '罗马尼亚',
  'Russia': '俄罗斯', 'Rwanda': '卢旺达', 'Saint Kitts and Nevis': '圣基茨和尼维斯',
  'Saint Lucia': '圣卢西亚', 'Saudi Arabia': '沙特阿拉伯', 'Scotland': '苏格兰',
  'Senegal': '塞内加尔', 'Serbia': '塞尔维亚', 'Sierra Leone': '塞拉利昂',
  'Slovakia': '斯洛伐克', 'Slovenia': '斯洛文尼亚', 'Somalia': '索马里',
  'South Africa': '南非', 'Sri Lanka': '斯里兰卡', 'Suriname': '苏里南', 'Sweden': '瑞典',
  'Switzerland': '瑞士', 'Syria': '叙利亚', 'Tajikistan': '塔吉克斯坦',
  'Tanzania': '坦桑尼亚', 'Thailand': '泰国', 'Togo': '多哥',
  'Trinidad and Tobago': '特立尼达和多巴哥', 'Tunisia': '突尼斯', 'Türkiye': '土耳其',
  'Uganda': '乌干达', 'Ukraine': '乌克兰', 'United Arab Emirates': '阿联酋',
  'United States': '美国', 'Uzbekistan': '乌兹别克斯坦', 'Vanuatu': '瓦努阿图',
  'Venezuela': '委内瑞拉', 'Wales': '威尔士', 'Yemen': '也门', 'Zambia': '赞比亚',
  'Zimbabwe': '津巴布韦',
  // 传奇球员数据中已是中文国籍，补自映射保证全覆盖
  '巴西': '巴西', '阿根廷': '阿根廷', '荷兰': '荷兰', '德国': '德国',
  '西班牙': '西班牙', '葡萄牙': '葡萄牙', '法国': '法国', '意大利': '意大利',
  '墨西哥': '墨西哥', '英格兰': '英格兰', '威尔士': '威尔士',
};
function lgLabel(lg) { return LEAGUE_LABELS[lg] || lg; }
function nationLabel(nt) { return NATION_LABELS[nt] || nt; }

// 俱乐部中文名（未收录的显示原文）
const CLUB_LABELS = {
  'Real Madrid': '皇家马德里', 'FC Barcelona': '巴塞罗那', 'Liverpool': '利物浦',
  'Al Hilal': '利雅得新月', 'Arsenal': '阿森纳', 'Manchester City': '曼城',
  'Newcastle United': '纽卡斯尔联', 'Tottenham Hotspur': '托特纳姆热刺',
  'FC Bayern München': '拜仁慕尼黑', 'Inter': '国际米兰', 'Atlético Madrid': '马德里竞技',
  'Napoli': '那不勒斯', 'Olympique de Marseille': '马赛', 'Borussia Dortmund': '多特蒙德',
  'Al Nassr': '利雅得胜利', 'Al Ittihad': '吉达联合', 'Paris Saint-Germain': '巴黎圣日耳曼',
  'Chelsea': '切尔西', 'Gimcheon Sangmu FC': '金泉尚武', 'Pohang Steelers': '浦项制铁',
  'Daegu FC': '大邱FC', 'Jeonbuk Hyundai Motors': '全北现代', 'Suwon FC': '水原FC',
  'Gangwon FC': '江原FC', 'East Bengal FC': '东孟加拉', 'Juventus': '尤文图斯',
  'Galatasaray SK': '加拉塔萨雷', 'Al Ahli SFC': '吉达国民', 'SL Benfica': '本菲卡',
  'Lazio': '拉齐奥', 'Sunderland': '桑德兰', 'VfB Stuttgart': '斯图加特',
  'Gimnasia y Esgrima La Plata': '拉普拉塔体操', '1. FC Nürnberg': '纽伦堡',
  'Al Qadsiah FC': '卡迪西亚', 'Roma': '罗马', 'Real Betis Balompié': '皇家贝蒂斯',
  'Nottingham Forest': '诺丁汉森林', 'FC Seoul': '首尔FC', 'Godoy Cruz': '戈多伊克鲁斯',
  'Shanghai Shenhua': '上海申花', 'Daejeon Citizen': '大田市民', '1. FC Magdeburg': '马格德堡',
  'Manchester United': '曼联', 'Athletic Club': '毕尔巴鄂竞技', 'Fenerbahçe SK': '费内巴切',
  'RB Leipzig': '莱比锡红牛', 'Boca Juniors': '博卡青年', 'Eintracht Frankfurt': '法兰克福',
  'Beijing Guoan': '北京国安', 'TSG 1899 Hoffenheim': '霍芬海姆', 'Lanús': '拉努斯',
  'UD Las Palmas': '拉斯帕尔马斯', 'Shanghai Port': '上海海港', 'Bayer 04 Leverkusen': '勒沃库森',
  'Dinamo Zagreb': '萨格勒布迪纳摩', 'River Plate': '河床', 'Aston Villa': '阿斯顿维拉',
  'Sporting CP': '葡萄牙体育', 'Feyenoord': '费耶诺德', 'Villarreal CF': '比利亚雷亚尔',
  'Fiorentina': '佛罗伦萨', 'Sheffield United': '谢菲尔德联', 'Vélez Sarsfield': '萨斯菲尔德',
  'Al Riyadh': '利雅得', 'Alverca': '阿尔韦卡',
  'Asociația Clubul Sportiv Petrolul 52': '石油普罗耶什蒂', 'Atalanta': '亚特兰大',
  'SV Werder Bremen': '云达不莱梅', 'Burnley': '伯恩利', 'VfL Bochum 1848': '波鸿',
  'Panathinaikos FC': '帕纳辛奈科斯', 'Racing Club': '竞技俱乐部', 'Club Brugge KV': '布鲁日',
  'FC Utrecht': '乌得勒支', 'Holstein Kiel': '基尔', 'Platense': '普拉滕斯',
  'Ferencvárosi Torna Club': '费伦茨瓦罗斯', 'BK Häcken': '赫根', 'Shakhtar Donetsk': '顿涅茨克矿工',
  'Real Zaragoza': '萨拉戈萨', 'Jeju United FC': '济州联', 'Millwall FC': '米尔沃尔',
  'Independiente Rivadavia': '里瓦达维亚独立', 'Qingdao Hainiu FC': '青岛海牛',
  'Central Cordoba SdE': '中央科尔多瓦', 'ESTAC Troyes': '特鲁瓦', 'Avellino': '阿韦利诺',
  'FC Anyang': '安养FC', 'Peterborough United': '彼得堡联', 'IF Brommapojkarna': '布洛马波卡纳',
  'AC Milan': 'AC米兰', 'AEK Athens': 'AEK雅典', 'Brentford': '布伦特福德',
  'Real Oviedo': '皇家奥维耶多', "Newell's Old Boys": '纽维尔老男孩', 'FC Zürich': '苏黎世',
  'Sassuolo': '萨索洛', 'RSC Anderlecht': '安德莱赫特', 'Hamburger SV': '汉堡',
  'Belgrano de Córdoba': '贝尔格拉诺', 'Argentinos Juniors': '阿根廷青年人',
  'Wuhan Three Towns': '武汉三镇', 'Portsmouth': '朴茨茅斯', 'Henan FC': '河南',
  'Club Atlético Sarmiento': '萨尔米恩托', 'Wrexham': '雷克斯汉姆', 'GD Estoril Praia': '埃斯托里尔',
  'Tigre': '蒂格雷', 'NorthEast United': '东北联', 'Vejle Boldklub': '瓦埃勒', 'Hearts': '哈茨',
  'Sarpsborg 08 FF': '萨普斯堡08', 'Exeter City': '埃克塞特城', 'Gwangju FC': '光州FC',
  'RC Celta': '塞尔塔', 'Sporting Clube de Braga': '布拉加', 'Real Sociedad': '皇家社会',
  'Al Shabab': '利雅得青年', 'Torino': '都灵', '1. FSV Mainz 05': '美因茨',
  'Crystal Palace': '水晶宫', 'AS Monaco': '摩纳哥', 'Lille OSC': '里尔',
  'Sevilla FC': '塞维利亚', 'Rayo Vallecano': '巴列卡诺', 'Al Fateh': '法特赫',
  'Famalicão': '法马利康', 'St. Louis CITY SC': '圣路易斯城', 'FC Basel 1893': '巴塞尔',
  'New York Red Bulls': '纽约红牛', 'Chengdu Rongcheng': '成都蓉城', 'Royal Antwerp FC': '安特卫普',
  'Toulouse FC': '图卢兹', 'Norwich City': '诺维奇', 'Al Hazem FC': '哈兹姆',
  'Changchun Yatai': '长春亚泰', 'FC Schalke 04': '沙尔克04', 'Legia Warszawa': '华沙莱吉亚',
  // 其它常见俱乐部
  'Valencia CF': '瓦伦西亚', 'Getafe CF': '赫塔费', 'CA Osasuna': '奥萨苏纳',
  'RCD Mallorca': '马略卡', 'Girona FC': '赫罗纳', 'Deportivo Alavés': '阿拉维斯',
  'RCD Espanyol': '西班牙人', 'Real Valladolid': '巴利亚多利德', 'CD Leganés': '莱加内斯',
  'Wolverhampton Wanderers': '狼队', 'Everton': '埃弗顿', 'Fulham': '富勒姆',
  'AFC Bournemouth': '伯恩茅斯', 'Brighton & Hove Albion': '布莱顿', 'West Ham United': '西汉姆联',
  'Leicester City': '莱斯特城', 'Leeds United': '利兹联', 'Southampton': '南安普顿',
  'Ipswich Town': '伊普斯维奇', 'Watford': '沃特福德', 'Middlesbrough': '米德尔斯堡',
  'Stoke City': '斯托克城', 'Swansea City': '斯旺西', 'Cardiff City': '卡迪夫城',
  'Hull City': '赫尔城', 'Blackburn Rovers': '布莱克本', 'West Bromwich Albion': '西布罗姆维奇',
  'Queens Park Rangers': '女王公园巡游者', 'Coventry City': '考文垂', 'Preston North End': '普雷斯顿',
  'Bristol City': '布里斯托尔城', 'Derby County': '德比郡', 'Plymouth Argyle': '普利茅斯',
  'Sheffield Wednesday': '谢菲尔德星期三', 'Charlton Athletic': '查尔顿',
  'Bolton Wanderers': '博尔顿', 'Wigan Athletic': '维冈竞技', 'Luton Town': '卢顿',
  'SC Freiburg': '弗赖堡', 'VfL Wolfsburg': '沃尔夫斯堡',
  'Borussia Mönchengladbach': '门兴格拉德巴赫', 'FC Augsburg': '奥格斯堡',
  '1. FC Union Berlin': '柏林联合', 'FC St. Pauli': '圣保利', '1. FC Heidenheim 1846': '海登海姆',
  '1. FC Köln': '科隆', 'Hertha BSC': '柏林赫塔', 'Hannover 96': '汉诺威96',
  'Fortuna Düsseldorf': '杜塞尔多夫', 'Udinese': '乌迪内斯', 'Bologna': '博洛尼亚',
  'Genoa': '热那亚', 'Cagliari': '卡利亚里', 'Lecce': '莱切', 'Hellas Verona': '维罗纳',
  'Empoli': '恩波利', 'Parma': '帕尔马', 'Como': '科莫', 'Monza': '蒙扎', 'Venezia': '威尼斯',
  'Sampdoria': '桑普多利亚', 'Palermo': '巴勒莫', 'Olympique Lyonnais': '里昂',
  'OGC Nice': '尼斯', 'Stade Rennais FC': '雷恩', 'FC Nantes': '南特',
  'RC Strasbourg Alsace': '斯特拉斯堡', 'Montpellier HSC': '蒙彼利埃', 'RC Lens': '朗斯',
  'Stade de Reims': '兰斯', 'Stade Brestois 29': '布雷斯特', 'Le Havre AC': '勒阿弗尔',
  'AJ Auxerre': '欧塞尔', 'Angers SCO': '昂热', 'AS Saint-Étienne': '圣埃蒂安',
  'FC Metz': '梅斯', 'FC Lorient': '洛里昂', 'AJAX': '阿贾克斯', 'Ajax': '阿贾克斯',
  'PSV': '埃因霍温', 'AZ Alkmaar': '阿尔克马尔', 'FC Twente': '特温特',
  'FC Porto': '波尔图', 'Vitória SC': '吉马良斯', 'Boavista FC': '博阿维斯塔',
  'Beşiktaş JK': '贝西克塔斯', 'Trabzonspor': '特拉布宗',
  'Olympiacos FC': '奥林匹亚科斯', 'PAOK': '塞萨洛尼基', 'Celtic': '凯尔特人',
  'Rangers': '格拉斯哥流浪者', 'KRC Genk': '亨克', 'KAA Gent': '根特',
  'Standard Liège': '标准列日', 'Inter Miami CF': '迈阿密国际', 'LA Galaxy': '洛杉矶银河',
  'Los Angeles FC': '洛杉矶FC', 'Atlanta United FC': '亚特兰大联',
  'Seattle Sounders FC': '西雅图海湾人', 'Toronto FC': '多伦多FC',
  'Club América': '美洲队', 'CF Monterrey': '蒙特雷', 'Tigres UANL': '蒂格雷斯',
  'CD Guadalajara': '瓜达拉哈拉', 'Cruz Azul': '蓝十字', 'SE Palmeiras': '帕尔梅拉斯',
  'CR Flamengo': '弗拉门戈', 'Corinthians': '科林蒂安', 'São Paulo FC': '圣保罗',
  'Santos FC': '桑托斯', 'Fluminense FC': '弗鲁米嫩塞', 'Grêmio': '格雷米奥',
  'SC Internacional': '巴西国际', 'Cruzeiro': '克鲁塞罗', 'Atlético Mineiro': '米内罗竞技',
  'Botafogo': '博塔弗戈', 'CR Vasco da Gama': '瓦斯科达伽马', 'Independiente': '独立',
  'San Lorenzo': '圣洛伦索', 'Estudiantes de La Plata': '拉普拉塔大学生',
  'Peñarol': '佩纳罗尔', 'Club Nacional': '民族', 'Colo-Colo': '科洛科洛',
  'Al Sadd SC': '阿尔萨德', 'Al Duhail SC': '杜海勒', 'Al Ain FC': '阿尔艾因',
  'Persepolis': '波斯波利斯', 'Esteghlal': '埃斯特格拉尔', 'Ulsan HD FC': '蔚山HD',
  'Al Shabab FC': '利雅得青年',
  // 第二批常见俱乐部
  'Reading FC': '雷丁', 'SD Eibar': '埃瓦尔', 'Casa Pia': '卡萨皮亚',
  'Qingdao West Coast FC': '青岛西海岸', 'Real Valladolid CF': '巴利亚多利德',
  'Fortuna Sittard': '西塔德幸运', 'NEC Nijmegen': '奈梅亨', 'SK Rapid': '维也纳快速',
  'HJK Helsinki': '赫尔辛基HJK', 'Shandong Taishan': '山东泰山', 'CA Aldosivi': '阿尔多西维',
  'Rapid Bucuresti': '布加勒斯特快速', 'DSC Arminia Bielefeld': '比勒费尔德',
  'FC Dallas': '达拉斯FC', 'CFR Cluj': '克卢日', 'Estrela da Amadora': '阿马多拉之星',
  'CD Mirandés': '米兰德斯', 'Zagłębie Lubin': '卢宾', 'CA Banfield': '班菲尔德',
  '1. FC Schweinfurt 05': '施韦因富特05', 'Crewe Alexandra': '克鲁',
  'Jamshedpur FC': '詹谢普尔', 'Atlético Nacional': '国民竞技', 'Pisa': '比萨',
  'Rosario Central': '罗萨里奥中央', 'Paris FC': '巴黎FC',
  'Oud-Heverlee Leuven': '奥德赫弗利勒芬', 'Malmö FF': '马尔默',
  'Defensa y Justicia': '防御与正义', 'FC Red Bull Salzburg': '萨尔茨堡红牛',
  'Houston Dynamo': '休斯顿迪纳摩', 'Elche CF': '埃尔切', '1. FC Kaiserslautern': '凯泽斯劳滕',
  'Cremonese': '克雷莫内塞', 'Grenoble Foot 38': '格勒诺布尔', 'Oxford United': '牛津联',
  'Alianza Lima': '利马联盟', 'Go Ahead Eagles': '前进之鹰',
  'Real Sporting de Gijón': '希洪竞技', 'Carrarese': '卡拉雷塞',
  'Instituto Atlético Central Córdoba': '科尔多瓦学院', 'KVC Westerlo': '韦斯特洛',
  'Atlético Tucumán': '图库曼竞技', 'SC Preußen Münster': '明斯特普鲁士',
  'NAC Breda': '布雷达', 'Club Atlético San Martín': '圣马丁',
  'Rotherham United': '罗瑟勒姆联', 'CD Nacional': '国民队', 'FC Winterthur': '温特图尔',
  'FC Botoşani': '博托沙尼', 'TSV Hartberg': '哈特贝格', 'Málaga CF': '马拉加',
  'Dalian Yingbo': '大连英博', 'Falkirk': '福尔柯克', 'SV Wehen Wiesbaden': '韦恩威斯巴登',
  'Cultural Leonesa': '莱昂内萨文化', 'Hamarkameratene': '哈姆卡姆',
  'FC Groningen': '格罗宁根', 'Motherwell FC': '马瑟韦尔',
  'Deportivo Riestra': '里埃斯特拉', 'Inter Miami': '迈阿密国际', 'Al Ettifaq': '达曼协作',
  'SK Slavia Praha': '布拉格斯拉维亚', 'Dynamo Kyiv': '基辅迪纳摩', 'UD Almería': '阿尔梅里亚',
  'NEOM SC': 'NEOM', 'Al Taawoun FC': '布赖代合作', 'Hellas Verona FC': '维罗纳',
  'Hajduk Split': '哈伊杜克', 'Rio Ave FC': '里奥阿维', 'Gençlerbirliği SK': '青年联合',
  'Chicago Fire': '芝加哥火焰', 'FC Lugano': '卢加诺', 'Standard de Liège': '标准列日',
  'Kayserispor': '开塞利体育', 'San Diego FC': '圣迭戈FC', 'SC Paderborn 07': '帕德博恩',
  'Huracán': '飓风队', 'Zhejiang FC': '浙江队', 'SSC Bari': '巴里', 'APOEL FC': 'APOEL',
  'Al Fayha': '费哈', 'Yunnan Yukun': '云南玉昆', 'Gil Vicente FC': '吉马良斯B队',
  'SV Ried': '里德', 'Cercle Brugge KSV': '色格拉布鲁日', 'Racing Santander': '桑坦德竞技',
  'Barracas Central': '巴拉卡斯中央', 'Lech Poznań': '波兹南莱赫', 'FC Sion': '锡永',
  'TSV 1860 München': '慕尼黑1860', 'Reggiana': '雷吉亚纳', 'Al-Najma SC': '纳杰马',
  'WSG Tirol': '蒂罗尔', 'San Lorenzo de Almagro': '圣洛伦索', 'Bradford City': '布拉德福德',
  'Lincoln City': '林肯城', 'PEC Zwolle': '兹沃勒', 'Widzew Łódź': '罗兹维泽夫',
  'Blau-Weiß Linz': '林茨蓝白', 'Pescara': '佩斯卡拉', 'FC Hansa Rostock': '汉莎罗斯托克',
  'Frosinone': '弗罗西诺内', 'SV Zulte Waregem': '聚尔特瓦雷赫姆', 'FC Annecy': '阿讷西',
  'Stevenage': '斯蒂夫尼奇', 'Excelsior': '鹿特丹精英', 'Crawley Town': '克劳利',
  'TSV Havelse': '哈弗尔塞', 'FC Volendam': '福伦丹', 'Cheltenham Town': '切尔滕纳姆',
  'Barnet': '巴尼特', 'Sandefjord Fotball': '桑德菲尤尔', 'Kristiansund BK': '克里斯蒂安松',
  'Burton Albion': '伯顿', 'FK Haugesund': '豪格松',
  'Csíkszereda Miercurea Ciuc': '米耶尔库雷亚丘克', 'Accrington Stanley': '阿克灵顿',
  'VfB Stuttgart II': '斯图加特二队', 'Rangers FC': '格拉斯哥流浪者', 'FCSB': 'FCSB',
  'Viking FK': '维京', 'FC Cincinnati': '辛辛那提FC', 'Fulham FC': '富勒姆',
  'Gaziantep FK': '加济安泰普', 'Al Khaleej': '哈利吉', 'Nashville SC': '纳什维尔SC',
  'Medipol Başakşehir FK': '巴沙克城', 'SD Huesca': '韦斯卡',
  'América de Cali': '卡利美洲', 'LASK Linz': '林茨LASK', 'Libertad': '自由队',
  'Universitatea Cluj': '克卢日大学', 'Aberdeen': '阿伯丁', 'Cracovia': '克拉科维亚',
  'Orlando City SC': '奥兰多城', 'Tianjin Jinmen Tiger': '天津津门虎',
  'FK Austria Wien': '奥地利维也纳', 'Catanzaro': '卡坦扎罗',
  'Club Atlético Unión': '圣菲联合', 'Silkiberg IF': '锡尔克堡', 'Silkeborg IF': '锡尔克堡',
  'SpVgg Greuther Fürth': '菲尔特', 'Wycombe Wanderers': '威科姆', 'Molde FK': '莫尔德',
  'Clermont Foot 63': '克莱蒙', 'SV Darmstadt 98': '达姆施塔特', 'CD Castellón': '卡斯特利翁',
  'Huddersfield Town': '哈德斯菲尔德', 'Independiente del Valle': '山谷独立',
  'Wolfsberger AC': '沃尔夫斯贝格', 'Gillingham': '吉灵厄姆', '1. FC Saarbrücken': '萨尔布吕肯',
  'Port Vale': '波特维尔', 'Walsall': '沃尔索尔', 'CD Palestino': '巴勒斯坦人',
  'GKS Katowice': '卡托维兹', 'SS Juve Stabia': '尤韦斯塔比亚', 'Caracas FC': '加拉加斯',
  'Rodez Aveyron Football': '罗德兹', 'MSV Duisburg': '杜伊斯堡', 'Oldham Athletic': '奥尔德姆',
  'CD Tondela': '通德拉', 'FC Energie Cottbus': '科特布斯', 'Colchester United': '科尔切斯特联',
  'Unirea Slobozia': '斯洛博齐亚联合', 'Waterford FC': '沃特福德FC',
  'FK Bodø/Glimt': '博德闪耀', 'Karlsruher SC': '卡尔斯鲁厄',
  'Vancouver Whitecaps FC': '温哥华白帽', 'Union Saint-Gilloise': '圣吉尔联',
  'Sparta Praha': '布拉格斯巴达', 'Granada CF': '格拉纳达', 'Al Ain': '阿尔艾因',
  'Levante UD': '莱万特', 'FC København': '哥本哈根', 'Servette FC': '塞尔维特',
  'New York City FC': '纽约城', 'SK Sturm Graz': '格拉茨风暴', 'Livingston FC': '利文斯顿',
  'Djurgårdens IF': '尤尔加登', 'Birmingham City': '伯明翰', 'AIK': 'AIK',
  'SK Brann': '布兰', 'Burgos CF': '布尔戈斯', 'Fatih Karagümrük': '卡拉居姆吕克',
  'KV Mechelen': '梅赫伦', 'Górnik Zabrze': '扎布热矿工', 'Universitatea Craiova': '克拉约瓦大学',
  'Charlotte FC': '夏洛特FC', 'Hibernian': '希伯尼安', 'Padova': '帕多瓦',
  'Alanyaspor': '阿拉尼亚体育', 'Universidad Católica': '天主教大学',
  'Antalyaspor': '安塔利亚体育', 'Mjällby AIF': '米耶尔比', 'Cerro Porteño': '波特诺山丘',
  'Once Caldas': '卡尔达斯十一人', 'Bolívar': '玻利瓦尔',
  'Shenzhen Peng City': '深圳新鹏城', 'Eintracht Braunschweig': '布伦瑞克',
  'Sporting Club Bastia': '巴斯蒂亚', 'AD Ceuta FC': '休达',
  'Milton Keynes Dons': '米尔顿凯恩斯', 'Wisła Płock': '普沃茨克',
  'FC Luzern': '卢塞恩', 'SV Elversberg': '埃尔弗斯贝格', 'Notts County': '诺茨郡',
  'Grimsby Town': '格里姆斯比', 'Stockport County': '斯托克波特',
  'SC Heerenveen': '海伦芬', 'Northampton Town': '北安普顿', 'Mantova': '曼托瓦',
  'FC Argeș': '皮特什蒂', 'UTA Arad': '阿拉德', 'Heracles Almelo': '赫拉克勒斯',
  'Virtus Entella': '恩特拉', 'FC Goa': '果阿', 'Red Star FC': '红星',
  'SSV Jahn Regensburg': '雷根斯堡', 'Alemannia Aachen': '亚琛', 'SSV Ulm 1846': '乌尔姆',
  'Salford City': '索尔福德城', 'Telstar': '特尔斯达', 'Guaraní': '瓜拉尼',
  'Arka Gdynia': '格丁尼亚', 'Newport County': '纽波特', 'FC Erzgebirge Aue': '奥厄',
  'Oțelul Galați': '加拉茨钢铁', 'Fleetwood Town': '弗利特伍德', 'Meizhou Hakka': '梅州客家',
  'Chesterfield': '切斯特菲尔德', 'Real Sociedad de Fútbol B': '皇家社会B队',
  'Kerala Blasters FC': '喀拉拉爆破手', 'Shelbourne FC': '谢尔伯恩',
  'Halmstads BK': '哈尔姆斯塔德', 'Drogheda United': '德罗赫达联', 'Cork City': '科克城',
  'US Boulogne Cote d\'Opale': '布洛涅', 'Adelaide United': '阿德莱德联',
  'Sparta Rotterdam': '鹿特丹斯巴达', 'Real Salt Lake': '皇家盐湖城',
  'Columbus Crew': '哥伦布机员', 'FC Arouca': '阿罗卡', 'Raków Częstochowa': '琴斯托霍瓦',
  'Atlanta United': '亚特兰大联', 'Portland Timbers': '波特兰伐木者',
  'Universidad de Chile': '智利大学', 'Spezia': '斯佩齐亚', 'Talleres': '塔列雷斯',
  'BSC Young Boys': '伯尔尼年轻人', 'Randers FC': '兰讷斯', 'Viktoria Plzeň': '比尔森胜利',
  'Al Akhdoud Saudi Club': '阿赫杜德', 'Cambridge United': '剑桥联', 'Santa Clara': '圣克拉拉',
  'Kocaelispor': '科贾埃利体育', 'Al Kholood': '赫卢德', 'Cádiz CF': '加的斯',
  'San Jose Earthquakes': '圣何塞地震', 'Modena': '摩德纳', 'Amiens SC': '亚眠',
  'Albacete Balompié': '阿尔瓦塞特', 'FC Thun': '图恩', 'FC Nordsjælland': '北西兰',
  'Jagiellonia Białystok': '比亚韦斯托克', 'DC United': '华盛顿特区联', 'Barnsley': '巴恩斯利',
  'Korona Kielce': '凯尔采科罗纳', 'FCV Farul Constanța': '康斯坦察灯塔',
  'Leyton Orient': '莱顿东方', 'SC Rheindorf Altach': '阿尔塔赫', 'Córdoba CF': '科尔多瓦',
  'AVS Futebol SAD': 'AVS', 'Kilmarnock': '基尔马诺克', 'Piast Gliwice': '格利维采皮亚斯特',
  'RAAL La Louvière': '拉卢维埃', 'FC Hermannstadt': '赫尔曼施塔特',
  'Perth Glory': '珀斯光荣', 'SV Waldhof Mannheim': '曼海姆', 'VfL Osnabrück': '奥斯纳布吕克',
  'Mohun Bagan Super Giant': '莫亨巴甘', 'Fredrikstad FK': '弗雷德里克斯塔德',
  'IK Sirius': '天狼星', 'Le Mans FC': '勒芒', 'SC Verl': '费尔', 'Bromley': '布罗姆利',
  'AFC Wimbledon': '温布尔登', 'Metaloglobus București': '布加勒斯特金属', 'Swindon Town': '斯温登',
  'San Antonio Bulo Bulo': '圣安东尼奥', 'Viktoria Köln': '科隆维多利亚',
  'Harrogate Town': '哈罗盖特', 'Doncaster Rovers': '唐卡斯特', 'Fredericia': '弗雷德里西亚',
  'Shamrock Rovers': '沙姆洛克流浪', 'Grazer AK 1902': '格拉茨AK', 'Bristol Rovers': '布里斯托尔流浪',
  'Sligo Rovers': '斯莱戈流浪', 'Samsunspor': '萨姆松体育', 'Palermo FC': '巴勒莫',
  'Eyüpspor': '埃于普体育', 'Südtirol': '南蒂罗尔', 'IFK Norrköping': '诺尔雪平',
  'LDU Quito': '基多大学', 'Damac FC': '达马克', 'Moreirense FC': '莫雷伦斯',
  'En Avant Guingamp': '甘冈', 'Universitario de Deportes': '大学生队',
  'RC Deportivo de La Coruña': '拉科鲁尼亚', 'FCV Dender EH': '登德尔',
  'Philadelphia Union': '费城联', 'Dinamo Bucureşti': '布加勒斯特迪纳摩',
  'Hammarby Fotboll': '哈马比', 'Sydney FC': '悉尼FC', 'Motor Lublin': '卢布林摩托',
  'Qarabağ FK': '卡拉巴赫', 'Royal Charleroi Sporting Club': '沙勒罗瓦',
  'Rot-Weiss Essen': '埃森红白', 'Western Sydney Wanderers': '西悉尼流浪者',
  'Odense Boldklub': '欧登塞', 'Barcelona de Guayaquil': '瓜亚基尔巴塞罗那',
  'Strømsgodset IF': '斯特罗姆戈德塞特', 'FC Lausanne-Sport': '洛桑体育',
  'St Patrick\'s Athletic FC': '圣帕特里克', 'Radomiak Radom': '拉多姆',
  'Dundee FC': '邓迪', 'Bruk-Bet Termalica Nieciecza': '涅切恰',
  'Sønderjyske Fodbold': '森讷于斯克', 'Dynamo Dresden': '德累斯顿迪纳摩',
  'GAIS': 'GAIS', 'CF Montréal': '蒙特利尔', 'FC Andorra': '安道尔FC', 'Tromsø IL': '特罗姆瑟',
  'Degerfors IF': '德格福什', 'Sportivo Luqueño': '卢克尼奥', 'KFUM-Kameratene Oslo': 'KFUM奥斯陆',
  'Barrow': '巴罗', 'Grasshopper Club Zürich': '苏黎世草蜢', 'Bryne FK': '布吕讷',
  'Östers IF': '厄斯特', 'Hyderabad FC': '海得拉巴', 'TSG 1899 Hoffenheim II': '霍芬海姆二队',
  'Konyaspor': '科尼亚体育', 'Kasımpaşa SK': '卡斯帕萨', 'Brøndby IF': '布隆德比',
  'FC Midtjylland': '中日德兰', 'Melbourne City FC': '墨尔本城',
  'Colorado Rapids': '科罗拉多急流', 'FC St.Gallen 1879': '圣加仑',
  'Sint-Truidense VV': '圣特雷登', 'New England Revolution': '新英格兰革命',
  'IF Elfsborg': '埃尔夫斯堡', 'Sporting Kansas City': '堪萨斯城竞技', 'Pau FC': '波城',
  'Austin FC': '奥斯汀FC', 'AS Nancy Lorraine': '南锡', 'Brisbane Roar': '布里斯班狮吼',
  'Bengaluru FC': '班加罗尔', 'Stade Lavallois Mayenne FC': '拉瓦勒',
  'Dundee United FC': '邓迪联', 'Mumbai City': '孟买城', 'USL Dunkerque': '敦刻尔克',
  'Viborg FF': '维堡', 'Deportes Iquique': '伊基克', 'FC Ingolstadt 04': '因戈尔施塔特',
  'Unión Española': '西班牙联', 'Lechia Gdańsk': '格但斯克莱希亚',
  'Mansfield Town': '曼斯菲尔德', 'Newcastle Jets': '纽卡斯尔喷气机',
  'Tranmere Rovers': '特兰米尔', 'Galway United': '戈尔韦联', 'Çaykur Rizespor': '里泽体育',
  'Cesena FC': '切塞纳', 'FBC Melgar': '梅尔加', 'Deportivo Táchira': '塔奇拉',
  'Pogoń Szczecin': '什切青波贡', 'Aarhus Gymnastikforening': '奥胡斯',
  'Atlético Bucaramanga': '布卡拉曼加', 'Vålerenga Fotball': '瓦勒伦加',
  'Auckland FC': '奥克兰FC', 'Göztepe SK': '格兹泰佩', 'St. Mirren': '圣米伦',
  'IFK Värnamo': '韦纳穆', 'Wellington Phoenix': '惠灵顿凤凰',
  'Atlético Grau': '格劳竞技', 'Cienciano': '西恩西亚诺', 'Bohemian FC': '波希米亚人',
  'Derry City': '德里城', 'Rosenborg BK': '罗森博格', 'Sporting Cristal': '水晶体育',
  'Blackpool FC': '布莱克浦', 'Macarthur FC': '麦克阿瑟', 'Mushuc Runa': '穆舒克鲁纳',
  'Universidad Católica del Ecuador': '厄瓜多天主教大学', 'IFK Göteborg': '哥德堡',
  'Boston River': '波士顿河', 'Melbourne Victory': '墨尔本胜利', 'Punjab FC': '旁遮普FC',
  'Internacional': '巴西国际', 'Fluminense': '弗鲁米嫩塞', 'Palmeiras': '帕尔梅拉斯',
  'Minnesota United FC': '明尼苏达联', 'Cerro Largo': '塞罗拉尔戈', 'Shrewsbury Town': '什鲁斯伯里',
  'Carabobo FC': '卡拉沃沃', 'Racing Club de Montevideo': '蒙得维的亚竞技',
  'Vitória': '维多利亚', 'Vasco da Gama': '瓦斯科达伽马', 'São Paulo': '圣保罗',
  'Bahia': '巴伊亚', 'Club Nacional de Football': '民族队', 'Fortaleza': '福塔莱萨',
  'Academia Puerto Cabello': '卡贝略港', 'Central Coast Mariners': '中央海岸水手',
};
function clubLabel(c) {
  if (!c || c === 'nan') return '';
  if (CLUB_LABELS[c]) return CLUB_LABELS[c];
  // 去掉常见后缀再试一次，例如 "Reading FC" → "Reading"
  const stripped = c.replace(/\s+(FC|CF|SC|AFC|AC|SK|BK|IF|FK|KV|SV|SD|CD|CA|CS|AS|US|RC|RCD|UD|KSV|VV)$/i, '').trim();
  if (CLUB_LABELS[stripped]) return CLUB_LABELS[stripped];
  return c;
}

// ---------- 页面切换 ----------
function switchPage(name) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  const page = document.getElementById('page-' + name);
  if (page) page.classList.add('active');
  document.querySelectorAll('.nav-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.page === name);
  });
  if (name === 'collection') renderCollection();
  if (name === 'trophies') renderTrophies();
  if (name === 'market') { renderMarket(); renderInventory(); }
  if (name === 'home') renderPackList();
}

// ---------- 主页卡包列表 ----------
function packLabel(key) {
  if (key.startsWith('league:')) return lgLabel(key.slice(7)) + '卡包';
  if (key.startsWith('nation:')) return nationLabel(key.slice(7)) + '卡包';
  return (PACK_META[key] || {}).name || key;
}
function packEmoji(key) {
  if (key.startsWith('league:')) return '🏆';
  if (key.startsWith('nation:')) return '🌍';
  return (PACK_META[key] || {}).icon || '🎁';
}
function allPackKeys() {
  return ['basic', 'top', 'legend', 'mixed'];
}

function renderPackList() {
  const box = document.getElementById('packList');
  if (!box) return;

  const LEAGUE_KEYS = ['Premier League', 'La Liga', 'Bundesliga', 'Serie A', 'Ligue 1'];
  const NATION_KEYS = ['Brazil', 'Argentina', 'France', 'England', 'Spain', 'Germany',
                       'Italy', 'Portugal', 'Netherlands', 'Belgium', 'Croatia', 'Uruguay'];

  // 三行固定展示：常规 / 俱乐部 / 国家队，没库存的也显示（灰色）
  const groups = [
    { title: '常规卡包', keys: ['basic', 'top', 'legend', 'mixed'] },
    { title: '俱乐部卡包', keys: LEAGUE_KEYS.map(l => 'league:' + l) },
    { title: '国家队卡包', keys: NATION_KEYS.map(n => 'nation:' + n) },
  ].map(g => ({
    title: g.title,
    // 有库存的排在前面，灰色（无库存）的排到后面
    keys: g.keys.map(k => ({ k, n: packCount(k) }))
      .sort((a, b) => (a.n > 0 ? 0 : 1) - (b.n > 0 ? 0 : 1)),
  }));

  const available = groups.flatMap(g => g.keys).filter(x => x.n > 0).map(x => x.k);
  if (!state.currentPack || packCount(state.currentPack) <= 0) {
    state.currentPack = available.length ? available[0] : null;
  }

  document.getElementById('emptyHint').style.display = available.length ? 'none' : 'block';

  box.innerHTML = groups.map(g => `
    <div class="pack-group">
      <div class="pack-group-title">${g.title}</div>
      <div class="pack-scroll-wrap">
        <div class="pack-chips">
          ${g.keys.map(({ k, n }) => `
            <div class="pack-chip ${state.currentPack === k ? 'selected' : ''} ${n === 0 ? 'empty' : ''}" data-key="${k}">
              <span class="chip-icon">${packEmoji(k)}</span>
              <span class="chip-name">${packLabel(k)}</span>
              <span class="chip-count">${n}</span>
            </div>`).join('')}
        </div>
        <span class="more-dots">……</span>
      </div>
    </div>
  `).join('');

  // 判断每行是否溢出，溢出时在行尾显示省略号提示，滑到末尾后隐藏
  box.querySelectorAll('.pack-scroll-wrap').forEach(wrap => {
    const sc = wrap.querySelector('.pack-chips');
    const update = () => {
      const overflow = sc.scrollWidth > sc.clientWidth + 4;
      const atEnd = sc.scrollLeft + sc.clientWidth >= sc.scrollWidth - 4;
      wrap.classList.toggle('can-scroll', overflow && !atEnd);
    };
    sc.addEventListener('scroll', update);
    update();
  });

  box.querySelectorAll('.pack-chip').forEach(el => {
    el.addEventListener('click', () => {
      state.currentPack = el.dataset.key;
      renderPackList();
      updateDrawButtons();
    });
  });

  updateDrawButtons();
}

function updateDrawButtons() {
  const key = state.currentPack;
  const count = key ? packCount(key) : 0;
  const btn = document.getElementById('drawBtn');
  const btn10 = document.getElementById('drawX10');
  if (!btn || !btn10) return;

  btn.disabled = count < 1;
  btn.textContent = count > 0 ? `单抽 (${count})` : '单抽';

  if (count >= 10) {
    btn10.disabled = false;
    btn10.textContent = '十连 (10)';
  } else if (count >= 1) {
    btn10.disabled = false;
    btn10.textContent = `${count} 抽`;
  } else {
    btn10.disabled = true;
    btn10.textContent = '十连';
  }
}

// ---------- 抽卡 ----------
function startDraw(count) {
  const key = state.currentPack;
  if (!key) { showToast('先去市场领取卡包'); return; }
  if (!getPool(key).length) { showToast('该卡包暂无球员数据'); return; }
  if (!consumePack(key, count)) { showToast('卡包次数不足'); return; }

  const cards = [];
  for (let i = 0; i < count; i++) {
    const c = drawOneFrom(key);
    if (!c) break;
    cards.push(c);
    state.totalDraws++;
    if (!state.collected.includes(c.id)) {
      state.collected.push(c.id);
      state.collectedAt[String(c.id)] = Date.now() + i;
    }
    // 非酋连击统计
    if (c.rarity === 'N') {
      state.nStreak++;
      if (state.nStreak > state.maxNStreak) state.maxNStreak = state.nStreak;
    } else {
      state.nStreak = 0;
    }
    addProgress(c);
  }
  // 卡池已全部收录：把没抽掉的次数退回
  if (cards.length < count) {
    addPack(key, count - cards.length);
    showToast(`该卡包球员已全部集齐，退回 ${count - cards.length} 次`);
  }
  saveState();
  renderPackList();

  if (!cards.length) return;
  state.currentCards = cards;
  state.packIndex = 0;
  playPackAnimation(key, cards.length, () => showCardResult());
}

function playPackAnimation(key, count, done) {
  const modal = document.getElementById('packModal');
  const box = document.getElementById('packBox');
  const emoji = document.getElementById('packEmoji');
  const sub = document.getElementById('packSub');

  emoji.textContent = packEmoji(key);
  sub.textContent = packLabel(key) + ' × ' + count;

  box.classList.remove('opening');
  modal.classList.remove('hidden');
  void box.offsetWidth; // 重置动画
  box.classList.add('opening');

  // 卡包内最高稀有度决定光效
  const best = state.currentCards.reduce((acc, c) => {
    const order = { N: 0, R: 1, SR: 2, SSR: 3, UR: 4 };
    return order[c.rarity] > order[acc] ? c.rarity : acc;
  }, 'N');
  box.dataset.rarity = best;

  setTimeout(() => {
    modal.classList.add('hidden');
    box.classList.remove('opening');
    if (done) done();
  }, 1500);
}

function showCardResult() {
  if (!state.currentCards.length) return;
  const modal = document.getElementById('cardModal');
  const counter = document.getElementById('revealCounter');
  counter.textContent = state.currentCards.length > 1
    ? `第 ${state.packIndex + 1} / ${state.currentCards.length} 张`
    : '';

  const card = state.currentCards[state.packIndex];
  document.getElementById('cardSlot').innerHTML = renderCardHTML(card);

  const el = document.querySelector('#cardSlot .player-card');
  if (el) el.classList.add('reveal-' + card.rarity.toLowerCase());

  const fav = state.favorited.includes(card.id);
  const btn = document.getElementById('collectBtn');
  btn.textContent = fav ? '❤️ 已收藏' : '🤍 收藏';
  btn.classList.toggle('collected', fav);

  document.getElementById('nextBtn').style.display =
    state.packIndex < state.currentCards.length - 1 ? 'inline-block' : 'none';
  document.getElementById('closeBtn').textContent =
    state.packIndex < state.currentCards.length - 1 ? '跳过全部' : '收下';

  modal.classList.remove('hidden');
}

// ---------- 卡片渲染 ----------
const STAT_LABELS = { pace: '速度', shooting: '射门', passing: '传球', dribbling: '盘带', defending: '防守', physic: '身体' };

function renderCardHTML(card) {
  const img = card.image ? `players/images/${card.image}` : '';
  const ph = card.is_legend ? '👑' : '⚽';
  const isGK = card.position === 'GK' && !!card.gk;
  let stats = '';
  if (!isGK) {
    for (const [k, label] of Object.entries(STAT_LABELS)) {
      const v = card.stats[k];
      stats += `<div class="stat-item"><span class="stat-name">${label}</span><span class="stat-val${v >= 85 ? ' high' : ''}">${v}</span></div>`;
    }
  }
  let tag = '';
  if (card.version === 'prime') tag = `<div class="card-version-tag prime${card.elite ? ' elite' : ''}">巅峰版</div>`;
  else if (card.is_legend) tag = '<div class="card-version-tag legend">传奇</div>';

  const ageStr = card.is_legend || !card.age ? '' : ` · ${card.age}岁`;
  const cls = [
    'player-card',
    'card-' + card.rarity.toLowerCase(),
    card.is_legend ? 'is-legend' : '',
    card.version === 'prime' ? 'is-prime' : '',
    card.elite ? 'is-elite' : '',
  ].filter(Boolean).join(' ');

  const seasonBand = card.version === 'prime'
    ? `<div class="season-band${card.elite ? ' elite-band' : ''}">⭐ ${card.season || card.prime_year || '巅峰'} 赛季</div>`
    : (card.is_legend ? `<div class="season-band legend-band">👑 传奇生涯</div>` : '');

  const GK_LABELS = { diving: '扑救', handling: '手控', kicking: '开球', positioning: '站位', reflexes: '反应', speed: '速度' };
  const gkStats = (card.position === 'GK' && card.gk)
    ? `<div class="card-gk">
         <div class="gk-title">守门能力</div>
         <div class="gk-grid">
           ${Object.entries(GK_LABELS).map(([k, label]) => {
             const v = card.gk[k];
             return `<div class="stat-item"><span class="stat-name">${label}</span><span class="stat-val${v >= 85 ? ' high' : ''}">${v}</span></div>`;
           }).join('')}
         </div>
       </div>`
    : '';
  const eliteRibbon = card.elite ? '<div class="elite-ribbon">👑 ELITE 巅峰</div>' : '';
  // 普通巅峰卡若为历史赛季且俱乐部未经核实，则不显示俱乐部，避免展示错误信息
  const showClub = !(card.version === 'prime' && !card.elite && !card.club_verified
    && Number(card.season) < 2025);
  return `
    <div class="${cls}">
      <div class="card-shine"></div>
      ${eliteRibbon}
      ${tag}
      <div class="rarity-badge ${card.rarity.toLowerCase()}">${card.rarity}</div>
      <div class="photo-wrap">
        <img class="player-photo" src="${img}" alt="${card.name}"
             onerror="this.style.display='none';this.parentElement.classList.add('noimg');this.parentElement.setAttribute('data-ph','${ph}')">
      </div>
      ${seasonBand}
      <div class="card-info">
        <div class="card-name">${card.name}</div>
        <div class="card-meta"><span>${card.position}</span>${showClub ? `<span>${clubLabel(card.club)}</span>` : ''}</div>
        <div class="card-meta"><span>${nationLabel(card.nationality)}${ageStr}</span></div>
        <div class="card-overall${card.overall >= 85 ? ' high' : ''}">${card.overall}</div>
        ${isGK ? '' : `<div class="card-stats">${stats}</div>`}
        ${gkStats}
        <div class="card-talent">${card.talent.name} · <span class="talent-level">${card.talent.level}级</span></div>
      </div>
    </div>`;
}

// ---------- 图鉴 ----------
function ownedCards() {
  return state.collected.map(id => CARD_MAP.get(String(id))).filter(Boolean);
}

function fillSelect(sel, values, labelFn) {
  if (!sel) return;
  const keep = sel.value;
  const opts = ['<option value="all">' + sel.dataset.all + '</option>']
    .concat(values.map(v => `<option value="${v}">${labelFn(v)}</option>`));
  sel.innerHTML = opts.join('');
  if (values.includes(keep)) sel.value = keep;
}

function renderCollection() {
  const grid = document.getElementById('collectionGrid');
  const owned = ownedCards();

  document.getElementById('collectedCount').textContent = `已收录 ${owned.length} 张`;
  const favBtn = document.getElementById('favToggle');
  if (favBtn) {
    favBtn.textContent = `⭐ 收藏 ${owned.filter(c => state.favorited.includes(c.id)).length} 张`;
  }

  // 动态填充联赛 / 国家队下拉
  const leagueSel = document.getElementById('filterLeague');
  const nationSel = document.getElementById('filterNation');
  if (leagueSel && !leagueSel.dataset.all) {
    leagueSel.dataset.all = '全部联赛';
    nationSel.dataset.all = '全部国家队';
  }
  const leagues = [...new Set(owned.filter(c => !c.is_legend).map(c => c.league))].sort();
  const nations = [...new Set(owned.map(c => c.nationality))].sort();
  fillSelect(leagueSel, leagues, lgLabel);
  fillSelect(nationSel, nations, nationLabel);

  const fl = leagueSel ? leagueSel.value : 'all';
  const fn = nationSel ? nationSel.value : 'all';
  const fp = document.getElementById('filterPosition')?.value || 'all';

  // SSR 子分类只在 SSR 分类下显示
  const ssrRow = document.getElementById('ssrFilter');
  if (ssrRow) {
    ssrRow.style.display = currentFilter === 'SSR' ? 'flex' : 'none';
    ssrRow.querySelectorAll('.filter-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.ssr === currentSSRFilter));
  }

  COLLECTION_VIEW = owned.filter(c => {
    if (currentFilter === 'fav') {
      if (!state.favorited.includes(c.id)) return false;
    } else if (currentFilter === 'prime') {
      // 巅峰版分类只放 27 张精英巅峰卡
      if (!c.elite) return false;
    } else if (currentFilter === 'legend') {
      if (!c.is_legend) return false;
    } else if (currentFilter === 'UR') {
      // 巅峰卡与传奇卡虽为 UR 品质，但只在各自分类中展示
      if (c.rarity !== 'UR' || c.version === 'prime' || c.is_legend) return false;
    } else if (currentFilter === 'SSR') {
      if (c.rarity !== 'SSR') return false;
      if (currentSSRFilter === 'current' && c.version === 'prime') return false;
      if (currentSSRFilter === 'prime' && !(c.version === 'prime' && !c.elite)) return false;
    } else if (currentFilter !== 'all' && c.rarity !== currentFilter) return false;
    if (fl !== 'all' && c.league !== fl) return false;
    if (fn !== 'all' && c.nationality !== fn) return false;
    if (fp !== 'all' && c.position !== fp) return false;
    return true;
  });

  // 排序：时间（兼容旧存档，无记录时用收录顺序）或评分
  const sortVal = document.getElementById('filterSort')?.value || 'time-desc';
  const idxMap = new Map(state.collected.map((id, i) => [String(id), i]));
  const timeOf = c => {
    const t = state.collectedAt[String(c.id)];
    return typeof t === 'number' ? t : (idxMap.get(String(c.id)) || 0);
  };
  if (sortVal === 'time-asc') COLLECTION_VIEW.sort((a, b) => timeOf(a) - timeOf(b));
  else if (sortVal === 'ovr-desc') COLLECTION_VIEW.sort((a, b) => b.overall - a.overall || timeOf(b) - timeOf(a));
  else if (sortVal === 'ovr-asc') COLLECTION_VIEW.sort((a, b) => a.overall - b.overall || timeOf(b) - timeOf(a));
  else COLLECTION_VIEW.sort((a, b) => timeOf(b) - timeOf(a));

  if (!COLLECTION_VIEW.length) {
    grid.innerHTML = `<div class="grid-empty">没有符合筛选条件的卡片</div>`;
    return;
  }

  grid.innerHTML = COLLECTION_VIEW.map((card, i) => {
    const img = card.image ? `players/images/${card.image}` : '';
    const ph = card.is_legend ? '👑' : '⚽';
    const fav = state.favorited.includes(card.id) ? '❤️ ' : '';
    const badge = card.version === 'prime' ? `<span class="mini-tag prime">${card.season}</span>` : '';
    return `
      <div class="mini-card border-${card.rarity.toLowerCase()} ${card.is_legend ? 'is-legend' : ''} ${card.version === 'prime' ? 'is-prime' : ''} ${card.elite ? 'is-elite' : ''}" data-i="${i}">
        <div class="mini-img-wrap">
          <img class="mini-card-img" src="${img}" alt=""
               onerror="this.style.display='none';this.parentElement.classList.add('noimg');this.parentElement.setAttribute('data-ph','${ph}')">
          <span class="mini-ovr">${card.overall}</span>
          ${badge}
        </div>
        <div class="mini-card-info">
          <div class="mini-card-name">${fav}${card.short_name || card.name}</div>
          <div class="mini-card-rarity" style="color:${rarityColor(card.rarity)}">${card.rarity}</div>
        </div>
      </div>`;
  }).join('');

  grid.querySelectorAll('.mini-card').forEach(el => {
    el.addEventListener('click', () => showCardDetail(COLLECTION_VIEW[+el.dataset.i]));
  });
}

function rarityColor(r) {
  return { UR: '#ff00ff', SSR: '#ffd700', SR: '#9966ff', R: '#4488ff', N: '#999' }[r] || '#fff';
}

function toggleFavorite(card) {
  if (!card) return;
  const i = state.favorited.indexOf(card.id);
  if (i >= 0) state.favorited.splice(i, 1); else state.favorited.push(card.id);
  saveState();
}

function updateDetailFavBtn() {
  const btn = document.getElementById('detailCollectBtn');
  if (!btn || !DETAIL_CARD) return;
  const fav = state.favorited.includes(DETAIL_CARD.id);
  btn.textContent = fav ? '❤️ 已收藏' : '🤍 收藏';
  btn.classList.toggle('collected', fav);
}

function showCardDetail(card) {
  if (!card) return;
  DETAIL_CARD = card;
  document.getElementById('bigCard').innerHTML = renderCardHTML(card);
  updateDetailFavBtn();
  document.getElementById('cardDetailModal').classList.remove('hidden');
}

// ---------- 奖杯（多阶段） ----------
const TROPHY_CHAINS = [
  { id: 'draws',    name: '开包次数',   icon: '🎯', stages: [10, 50, 200, 500],  type: 'draws',        req: '累计开包 {n} 次' },
  { id: 'unique',   name: '图鉴收集',   icon: '📖', stages: [50, 200, 500, 1000], type: 'unique',      req: '图鉴收录 {n} 张不同卡牌' },
  { id: 'fav',      name: '收藏家',     icon: '❤️', stages: [10, 50, 100],       type: 'favorites',    req: '收藏（❤️）{n} 张卡牌' },
  { id: 'ssr',      name: 'SSR 猎手',   icon: '🌟', stages: [10, 50, 100],       type: 'ssr',          req: '获得 {n} 张 SSR 及以上卡牌' },
  { id: 'ur',       name: '欧皇降临',   icon: '👑', stages: [1, 5, 20],          type: 'ur',           req: '获得 {n} 张 UR 卡牌' },
  { id: 'legend',   name: '传奇猎手',   icon: '🔥', stages: [3, 10, 20],         type: 'legends',      req: '集齐 {n} 位传奇球员' },
  { id: 'level',    name: '等级达人',   icon: '🆙', stages: [5, 10, 25, 50],     type: 'level',        req: '等级达到 Lv{n}' },
  { id: 'country',  name: '环游世界',   icon: '🌍', stages: [10, 25, 40],        type: 'countries',    req: '收集 {n} 个不同国籍的球员' },
  { id: 'league',   name: '联赛通',     icon: '🏆', stages: [3, 5],              type: 'leagues',      req: '收集 {n} 个不同联赛的球员' },
  { id: 'position', name: '位置全通',   icon: '⚽', stages: [4],                 type: 'positions',    req: '集齐前锋、中场、后卫、门将四个位置' },
  { id: 'high',     name: '巨星猎手',   icon: '💎', stages: [1, 10, 50],         type: 'highoverall',  req: '获得 {n} 张总评 90+ 的卡牌' },
  { id: 'prime',    name: '巅峰收藏',   icon: '📈', stages: [1, 20, 100],        type: 'prime',        req: '获得 {n} 张巅峰赛季版卡牌' },
  { id: 'nofate',   name: '非酋附体',   icon: '😅', stages: [8, 16, 24],         type: 'nstreak',      req: '连续 {n} 抽全部为 N 卡' },
];

const STAGE_NUM = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ'];

function trophyProgress(chain, owned) {
  switch (chain.type) {
    case 'draws': return state.totalDraws;
    case 'unique': return state.collected.length;
    case 'favorites': return state.favorited.length;
    case 'level': return state.level;
    case 'ssr': return owned.filter(c => c.rarity === 'SSR' || c.rarity === 'UR').length;
    case 'ur': return owned.filter(c => c.rarity === 'UR').length;
    case 'legends': return owned.filter(c => c.is_legend).length;
    case 'countries': return new Set(owned.map(c => c.nationality)).size;
    case 'leagues': return new Set(owned.filter(c => !c.is_legend).map(c => c.league)).size;
    case 'positions': return new Set(owned.map(c => (c.position || '?')[0])).size;
    case 'highoverall': return owned.filter(c => c.overall >= 90).length;
    case 'prime': return owned.filter(c => c.version === 'prime').length;
    case 'nstreak': return state.maxNStreak;
    default: return 0;
  }
}

function renderTrophies() {
  const grid = document.getElementById('trophiesGrid');
  const owned = ownedCards();
  let achievedStages = 0;
  let totalStages = 0;

  grid.innerHTML = TROPHY_CHAINS.map(chain => {
    const prog = trophyProgress(chain, owned);
    totalStages += chain.stages.length;
    let idx = 0;
    while (idx < chain.stages.length && prog >= chain.stages[idx]) idx++;
    achievedStages += idx;

    const stageName = idx > 0 ? ` ${STAGE_NUM[idx - 1] || idx}` : '';
    const next = idx < chain.stages.length ? chain.stages[idx] : null;
    const last = chain.stages[chain.stages.length - 1];
    const pct = next ? Math.min(100, prog / next * 100) : 100;
    const displayProgress = next ? `${prog}/${next}` : `${prog}/${last}`;
    const isMaxed = !next;
    const reqText = (chain.req || '').replace('{n}', next || last);

    return `
      <div class="trophy ${idx > 0 ? 'achieved' : ''} ${isMaxed ? 'maxed' : ''}">
        <div class="trophy-head">
          <span class="trophy-icon">${chain.icon}</span>
          <span class="trophy-stages">${idx}/${chain.stages.length}</span>
        </div>
        <div class="trophy-name">${chain.name}${stageName}</div>
        <div class="trophy-req">达成条件：${reqText}</div>
        <div class="trophy-desc">${displayProgress}${isMaxed ? ' · 已满级' : ''}</div>
        <div class="trophy-progress-bar"><div class="trophy-progress-fill" style="width:${pct}%"></div></div>
      </div>`;
  }).join('');

  document.getElementById('trophiesDone').textContent = achievedStages;
  document.getElementById('trophiesTotal').textContent = totalStages;
}

// ---------- 市场 ----------
function fmtCountdown(ms) {
  if (ms <= 0) return '';
  const s = Math.ceil(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

// 结算补给存储：离线/等待期间按间隔累积，最多存 SUPPLY[key].max 次
function syncSupply(key, now = Date.now()) {
  const cfg = SUPPLY[key];
  if (typeof state.charges[key] !== 'number') state.charges[key] = cfg.max;
  if (!state.claims[key]) state.claims[key] = now;
  if (state.charges[key] >= cfg.max) { state.claims[key] = now; return; }
  const gained = Math.floor((now - state.claims[key]) / cfg.interval);
  if (gained <= 0) return;
  state.charges[key] = Math.min(cfg.max, state.charges[key] + gained);
  state.claims[key] = state.charges[key] >= cfg.max ? now : state.claims[key] + gained * cfg.interval;
}

function renderMarket() {
  let anyReady = false;
  for (const key of ['basic', 'top']) {
    const btn = document.getElementById(key === 'basic' ? 'claimBasic' : 'claimTop');
    if (!btn) continue;
    syncSupply(key);
    const charges = state.charges[key];
    if (charges > 0) {
      anyReady = true;
      btn.disabled = false;
      btn.textContent = charges > 1 ? `领取 ×10（可领 ${charges} 次）` : '领取 ×10';
      btn.classList.add('ready');
    } else {
      const left = SUPPLY[key].interval - (Date.now() - (state.claims[key] || 0));
      btn.disabled = true;
      btn.textContent = fmtCountdown(left) + ' 后 +1';
      btn.classList.remove('ready');
    }
  }
  // 市场导航上的红点：有补给可领时显示
  document.querySelectorAll('.market-dot').forEach(dot => {
    dot.classList.toggle('show', anyReady);
  });
}

function claimSupply(key) {
  syncSupply(key);
  if (state.charges[key] <= 0) return;
  const wasFull = state.charges[key] >= SUPPLY[key].max;
  state.charges[key] -= 1;
  if (wasFull) state.claims[key] = Date.now();
  addPack(key, SUPPLY[key].amount);
  saveState();
  renderMarket();
  renderInventory();
  renderPackList();
  showToast(`领取成功：${packLabel(key)} ×${SUPPLY[key].amount} 次`);
}

function renderInventory() {
  const box = document.getElementById('inventoryList');
  if (!box) return;
  const keys = allPackKeys().filter(k => packCount(k) > 0);
  if (!keys.length) {
    box.innerHTML = `<div class="grid-empty">库存为空，等待免费补给</div>`;
    return;
  }
  box.innerHTML = keys.map(k => `
    <div class="inv-row" data-key="${k}">
      <span class="inv-icon">${packEmoji(k)}</span>
      <span class="inv-name">${packLabel(k)}</span>
      <span class="inv-count">×${packCount(k)}</span>
      <span class="inv-go">去开</span>
    </div>
  `).join('');
  box.querySelectorAll('.inv-row').forEach(el => {
    el.addEventListener('click', () => {
      state.currentPack = el.dataset.key;
      switchPage('home');
      renderPackList();
    });
  });
}

// ---------- Toast ----------
function showToast(msg) {
  const wrap = document.getElementById('toastWrap');
  if (!wrap) return;
  const div = document.createElement('div');
  div.className = 'toast';
  div.textContent = msg;
  wrap.appendChild(div);
  setTimeout(() => { div.classList.add('out'); }, 2600);
  setTimeout(() => { div.remove(); }, 3200);
}

// ---------- 事件绑定 ----------
document.addEventListener('DOMContentLoaded', () => {
  buildIndex();
  loadState();
  updateLevelUI();
  renderPackList();
  renderMarket();

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => switchPage(btn.dataset.page));
  });

  document.getElementById('drawBtn').addEventListener('click', () => startDraw(1));
  document.getElementById('drawX10').addEventListener('click', () => {
    const n = Math.min(10, packCount(state.currentPack || ''));
    if (n > 0) startDraw(n);
  });

  document.getElementById('collectBtn').addEventListener('click', () => {
    const card = state.currentCards[state.packIndex];
    if (!card) return;
    toggleFavorite(card);
    const btn = document.getElementById('collectBtn');
    const fav = state.favorited.includes(card.id);
    btn.textContent = fav ? '❤️ 已收藏' : '🤍 收藏';
    btn.classList.toggle('collected', fav);
  });

  document.getElementById('nextBtn').addEventListener('click', () => {
    if (state.packIndex < state.currentCards.length - 1) {
      state.packIndex++;
      showCardResult();
    }
  });

  document.getElementById('closeBtn').addEventListener('click', () => {
    document.getElementById('cardModal').classList.add('hidden');
    renderPackList();
  });

  document.querySelectorAll('.rarity-filter .filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      currentFilter = btn.dataset.rarity;
      document.querySelectorAll('.rarity-filter .filter-btn').forEach(b => b.classList.toggle('active', b === btn));
      renderCollection();
    });
  });

  document.querySelectorAll('#ssrFilter .filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      currentSSRFilter = btn.dataset.ssr;
      renderCollection();
    });
  });

  const sortSel = document.getElementById('filterSort');
  if (sortSel) sortSel.addEventListener('change', renderCollection);

  const favLink = document.getElementById('favToggle');
  if (favLink) {
    favLink.addEventListener('click', () => {
      currentFilter = 'fav';
      document.querySelectorAll('.rarity-filter .filter-btn').forEach(b =>
        b.classList.toggle('active', b.dataset.rarity === 'fav'));
      renderCollection();
    });
  }

  ['filterLeague', 'filterNation', 'filterPosition'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('change', renderCollection);
  });

  document.getElementById('claimBasic').addEventListener('click', () => claimSupply('basic'));
  document.getElementById('claimTop').addEventListener('click', () => claimSupply('top'));

  document.getElementById('detailCollectBtn').addEventListener('click', () => {
    toggleFavorite(DETAIL_CARD);
    updateDetailFavBtn();
    renderCollection();
  });

  document.getElementById('closeDetailBtn').addEventListener('click', () => {
    document.getElementById('cardDetailModal').classList.add('hidden');
  });
  document.getElementById('cardDetailModal').addEventListener('click', (e) => {
    if (e.target.id === 'cardDetailModal') e.currentTarget.classList.add('hidden');
  });

  // 每秒刷新市场倒计时
  tickTimer = setInterval(() => {
    if (document.getElementById('page-market').classList.contains('active')) renderMarket();
    else renderMarket();
  }, 1000);

  // 首次进入送一点启动卡包，避免开局空手
  if (state.totalDraws === 0 && state.level === 1 && state.progress === 0 &&
      !state.inventory.basic && !state.claims.basic) {
    state.inventory.basic = 10;
    saveState();
    renderPackList();
    showToast('新手礼包：综合卡包 ×10 次，先去抽一波吧！');
  }

  // 数据与首屏渲染完成，移除启动加载遮罩
  const boot = document.getElementById('bootLoading');
  if (boot) {
    boot.classList.add('hidden');
    setTimeout(() => boot.remove(), 400);
  }
});
