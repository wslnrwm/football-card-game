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
let tickTimer = null;

// ---------- 初始化索引 ----------
function buildIndex() {
  CARD_MAP = new Map();
  if (!window.PLAYERS) return;
  for (const p of window.PLAYERS) CARD_MAP.set(String(p.id), p);
}

// ---------- 卡池 ----------
function getPool(key) {
  if (!window.PLAYERS) return [];
  if (key === 'basic') return window.PLAYERS.filter(p => !p.is_legend);
  if (key === 'top') return window.PLAYERS.filter(p => !p.is_legend && ['SR', 'SSR', 'UR'].includes(p.rarity));
  if (key === 'legend') return window.PLAYERS.filter(p => p.is_legend);
  if (key === 'mixed') return window.PLAYERS.filter(p => !p.is_legend || p.is_legend);
  if (key.startsWith('league:')) {
    const lg = key.slice(7);
    return window.PLAYERS.filter(p => !p.is_legend && p.league === lg);
  }
  if (key.startsWith('nation:')) {
    const nt = key.slice(7);
    return window.PLAYERS.filter(p => !p.is_legend && p.nationality === nt);
  }
  return [];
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
function pickByRates(pool, rates) {
  if (!pool.length) return null;
  const order = ['UR', 'SSR', 'SR', 'R', 'N'];
  let rarity = rollRarity(rates);
  // 没有该稀有度就按顺序降级/升级兜底
  let candidates = pool.filter(p => p.rarity === rarity);
  if (!candidates.length) {
    for (const r of order) {
      const c = pool.filter(p => p.rarity === r);
      if (c.length) { candidates = c; break; }
    }
  }
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function drawOneFrom(key) {
  if (key === 'mixed') {
    if (Math.random() < 0.10) return pickByRates(getPool('legend'), RATES.legend);
    return pickByRates(getPool('top'), RATES.top);
  }
  if (key === 'top') return pickByRates(getPool('top'), RATES.top);
  if (key === 'legend') return pickByRates(getPool('legend'), RATES.legend);
  return pickByRates(getPool(key), RATES.basic);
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
};
function lgLabel(lg) { return LEAGUE_LABELS[lg] || lg; }
function nationLabel(nt) { return NATION_LABELS[nt] || nt; }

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

  state.totalDraws += count;
  const cards = [];
  for (let i = 0; i < count; i++) {
    const c = drawOneFrom(key);
    if (!c) break;
    cards.push(c);
    if (!state.collected.includes(c.id)) state.collected.push(c.id);
    // 非酋连击统计
    if (c.rarity === 'N') {
      state.nStreak++;
      if (state.nStreak > state.maxNStreak) state.maxNStreak = state.nStreak;
    } else {
      state.nStreak = 0;
    }
    addProgress(c);
  }
  saveState();
  renderPackList();

  state.currentCards = cards;
  state.packIndex = 0;
  playPackAnimation(key, count, () => showCardResult());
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
  let stats = '';
  for (const [k, label] of Object.entries(STAT_LABELS)) {
    const v = card.stats[k];
    stats += `<div class="stat-item"><span class="stat-name">${label}</span><span class="stat-val${v >= 85 ? ' high' : ''}">${v}</span></div>`;
  }
  let tag = '';
  if (card.version === 'prime') tag = '<div class="card-version-tag prime">巅峰版</div>';
  else if (card.version === 'special') tag = '<div class="card-version-tag special">特别版</div>';
  else if (card.is_legend) tag = '<div class="card-version-tag legend">传奇</div>';

  const ageStr = card.is_legend || !card.age ? '' : ` · ${card.age}岁`;
  const cls = [
    'player-card',
    'card-' + card.rarity.toLowerCase(),
    card.is_legend ? 'is-legend' : '',
    card.version === 'prime' ? 'is-prime' : '',
    card.version === 'special' ? 'is-special' : '',
  ].filter(Boolean).join(' ');

  const seasonBand = card.version === 'prime' || card.version === 'special'
    ? `<div class="season-band">⭐ ${card.season || card.prime_year || '巅峰'} 赛季</div>`
    : (card.is_legend ? `<div class="season-band legend-band">👑 传奇生涯</div>` : '');

  return `
    <div class="${cls}">
      <div class="card-shine"></div>
      ${tag}
      <div class="rarity-badge ${card.rarity.toLowerCase()}">${card.rarity}</div>
      <div class="photo-wrap">
        <img class="player-photo" src="${img}" alt="${card.name}"
             onerror="this.style.display='none';this.parentElement.classList.add('noimg');this.parentElement.setAttribute('data-ph','${ph}')">
      </div>
      ${seasonBand}
      <div class="card-info">
        <div class="card-name">${card.name}</div>
        <div class="card-meta"><span>${card.position}</span><span>${card.club || ''}</span></div>
        <div class="card-meta"><span>${card.nationality}${ageStr}</span></div>
        <div class="card-overall${card.overall >= 85 ? ' high' : ''}">${card.overall}</div>
        <div class="card-stats">${stats}</div>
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

  COLLECTION_VIEW = owned.filter(c => {
    if (currentFilter === 'fav') {
      if (!state.favorited.includes(c.id)) return false;
    } else if (currentFilter !== 'all' && c.rarity !== currentFilter) return false;
    if (fl !== 'all' && c.league !== fl) return false;
    if (fn !== 'all' && c.nationality !== fn) return false;
    if (fp !== 'all' && c.position !== fp) return false;
    return true;
  });

  if (!COLLECTION_VIEW.length) {
    grid.innerHTML = `<div class="grid-empty">没有符合筛选条件的卡片</div>`;
    return;
  }

  grid.innerHTML = COLLECTION_VIEW.map((card, i) => {
    const img = card.image ? `players/images/${card.image}` : '';
    const ph = card.is_legend ? '👑' : '⚽';
    const fav = state.favorited.includes(card.id) ? '❤️ ' : '';
    const badge = card.version === 'prime' ? `<span class="mini-tag prime">${card.season}</span>`
                : card.version === 'special' ? `<span class="mini-tag special">特</span>` : '';
    return `
      <div class="mini-card border-${card.rarity.toLowerCase()} ${card.is_legend ? 'is-legend' : ''} ${card.version === 'prime' ? 'is-prime' : ''}" data-i="${i}">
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

function showCardDetail(card) {
  if (!card) return;
  document.getElementById('bigCard').innerHTML = renderCardHTML(card);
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
  { id: 'special',  name: '特别收藏',   icon: '✨', stages: [1, 10],             type: 'special',      req: '获得 {n} 张特别版卡牌' },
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
    case 'special': return owned.filter(c => c.version === 'special').length;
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
    const i = state.favorited.indexOf(card.id);
    if (i >= 0) state.favorited.splice(i, 1); else state.favorited.push(card.id);
    saveState();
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

  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      currentFilter = btn.dataset.rarity;
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.toggle('active', b === btn));
      renderCollection();
    });
  });

  const favLink = document.getElementById('favToggle');
  if (favLink) {
    favLink.addEventListener('click', () => {
      currentFilter = 'fav';
      document.querySelectorAll('.filter-btn').forEach(b =>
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
});
