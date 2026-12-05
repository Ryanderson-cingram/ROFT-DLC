// ROFT-DLC Cartoon v4 交互小样脚本
// 新增：手牌恒定 1/3 折叠横滑 + 禁竖滑 + 边缘渐变检测 + 鼠标滚轮转横向滚动

const SKILLS = {
  steadfast:  { suit: "spade",   glyph: "♠", rank: "1", name: "恒心", tag: "弃 1 摸 1",   rule: "回合开始时，可弃 1 张手牌，再摸 1 张。" },
  grace:      { suit: "heart",   glyph: "♥", rank: "1", name: "恩惠", tag: "受罚 -2",     rule: "因惩罚或他人技能摸牌时少摸 2 张，至少摸 1 张。" },
  elite:      { suit: "heart",   glyph: "♥", rank: "3", name: "精英", tag: "点数 +1",     rule: "可将一张数字牌当作大 1 点打出（上限 9，剩 1 张时失效）。" },
  assault:    { suit: "diamond", glyph: "♦", rank: "1", name: "强袭", tag: "掷骰倍率",    rule: "出 +2/+4 可掷骰改倍率；也可重掷任意玩家的骰子。" },
  bloodthorn: { suit: "diamond", glyph: "♦", rank: "2", name: "血棘", tag: "惩罚封印",    rule: "你发起的惩罚会封印目标技能；回合开始可掷骰令其摸牌。" },
  sage:       { suit: "spade",   glyph: "♠", rank: "2", name: "先哲", tag: "样卡 · 未入池", rule: "摸 2 弃 2 并令一名玩家亮出技能。" },
  pursuit:    { suit: "heart",   glyph: "♥", rank: "2", name: "迫近", tag: "样卡 · 未入池", rule: "依次明置数字 0–9 触发特殊结算。" },
  duality:    { suit: "club",    glyph: "♣", rank: "2", name: "明暗", tag: "样卡 · 未入池", rule: "按手牌数摸牌并扣置部分牌用于交换。" },
};

const SEAT_PROFILES = {
  self:  { name: "凛（你）", art: "steadfast",  skillId: "steadfast",  statuses: [{ kind: "mark", text: "盗 2" }] },
  north: { name: "小满",     art: "pursuit",    skillId: null,         statuses: [{ kind: "rainbow", text: "五彩：不能只按颜色出牌" }] },
  west:  { name: "阿柴",     art: "grace",      skillId: "grace",      statuses: [{ kind: "seal", text: "⛓ 被老白血棘封印 · 发起惩罚解封" }] },
  east:  { name: "老白",     art: "bloodthorn", skillId: "bloodthorn", statuses: [{ kind: "mark", text: "魂 3/6" }] },
};

const COLOR_TOKENS = {
  R: ["var(--card-r)", "rgba(239, 66, 92, 0.54)", "红"],
  B: ["var(--card-b)", "rgba(50, 157, 242, 0.54)", "蓝"],
  Y: ["var(--card-y)", "rgba(255, 206, 56, 0.52)", "黄"],
  G: ["var(--card-g)", "rgba(46, 194, 126, 0.52)", "绿"],
};

const FACE_ICON = { skip: "⊘", rev: "⇄" };

// 预设 4 表情注册表（Fluent Emoji Color 风格矢量，与生产 @roft/design-tokens EmoteDef 对齐）
let emoteSvgSeq = 0;
const EMOTES = [
  {
    id: "nice",
    label: "赞！",
    tone: "positive",
    renderSvg(cls) {
      const u = `em-n-${++emoteSvgSeq}`;
      return `<svg class="${cls}" viewBox="0 0 64 64" aria-hidden="true">
        <defs>
          <radialGradient id="${u}-face" cx="38%" cy="28%" r="72%">
            <stop offset="0%" stop-color="#FFF28A"/>
            <stop offset="58%" stop-color="#FFC72C"/>
            <stop offset="100%" stop-color="#F28A18"/>
          </radialGradient>
          <linearGradient id="${u}-star" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#FFE761"/>
            <stop offset="100%" stop-color="#FF5E3A"/>
          </linearGradient>
        </defs>
        <circle cx="32" cy="32" r="27" fill="url(#${u}-face)" stroke="#241338" stroke-width="3.2"/>
        <ellipse cx="17" cy="38" rx="4.5" ry="2.8" fill="#FF7C6B" opacity="0.55"/>
        <ellipse cx="47" cy="38" rx="4.5" ry="2.8" fill="#FF7C6B" opacity="0.55"/>
        <path d="M20 15.5l2.7 5.7 6.3.8-4.6 4.4 1.2 6.2-5.6-3-5.6 3 1.2-6.2-4.6-4.4 6.3-.8Z" fill="url(#${u}-star)" stroke="#241338" stroke-width="2.1" stroke-linejoin="round"/>
        <path d="M44 15.5l2.7 5.7 6.3.8-4.6 4.4 1.2 6.2-5.6-3-5.6 3 1.2-6.2-4.6-4.4 6.3-.8Z" fill="url(#${u}-star)" stroke="#241338" stroke-width="2.1" stroke-linejoin="round"/>
        <path d="M20 39.5c2.2 7.5 7 11 12 11s9.8-3.5 12-11c-3.5 1.8-7.5 2.4-12 2.4s-8.5-.6-12-2.4Z" fill="#5D162C" stroke="#241338" stroke-width="2.3" stroke-linejoin="round"/>
        <path d="M25.5 46.8c2-1.9 4.3-2.6 6.5-2.6s4.5.7 6.5 2.6c-1.8 2.2-4 3.4-6.5 3.4s-4.7-1.2-6.5-3.4Z" fill="#FF6B85"/>
      </svg>`;
    },
  },
  {
    id: "smug",
    label: "得意",
    tone: "taunt",
    renderSvg(cls) {
      const u = `em-s-${++emoteSvgSeq}`;
      return `<svg class="${cls}" viewBox="0 0 64 64" aria-hidden="true">
        <defs>
          <radialGradient id="${u}-face" cx="38%" cy="28%" r="72%">
            <stop offset="0%" stop-color="#FFF080"/>
            <stop offset="58%" stop-color="#FFB924"/>
            <stop offset="100%" stop-color="#E67A12"/>
          </radialGradient>
          <linearGradient id="${u}-lens" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#4B3B78"/>
            <stop offset="100%" stop-color="#19102E"/>
          </linearGradient>
        </defs>
        <circle cx="32" cy="32" r="27" fill="url(#${u}-face)" stroke="#241338" stroke-width="3.2"/>
        <path d="M9.5 23.5h45v3.8l-2.6 1c-.9 5.9-4.5 9.6-10.3 9.6-5.2 0-8.2-3-9.6-7.6-1.4 4.6-4.4 7.6-9.6 7.6-5.8 0-9.4-3.7-10.3-9.6l-2.6-1Z" fill="url(#${u}-lens)" stroke="#241338" stroke-width="2.4" stroke-linejoin="round"/>
        <path d="M15.5 26.5l5.5 8.2M21.5 26.5l3 4.5M38.5 26.5l5.5 8.2M44.5 26.5l3 4.5" stroke="#B7E4FF" stroke-width="2.2" stroke-linecap="round" opacity="0.72"/>
        <path d="M23 44.5c4.2 3.2 12.2 2.9 18.5-2.6" fill="none" stroke="#241338" stroke-width="3.2" stroke-linecap="round"/>
        <path d="M40.5 40.5l3.5 1.8" stroke="#241338" stroke-width="2.6" stroke-linecap="round"/>
        <path d="M53 11l1.5 3.6 3.5 1.4-3.5 1.4L53 21l-1.5-3.6-3.5-1.4 3.5-1.4Z" fill="#FFF299" stroke="#241338" stroke-width="1.4" stroke-linejoin="round"/>
      </svg>`;
    },
  },
  {
    id: "shock",
    label: "啊这",
    tone: "react",
    renderSvg(cls) {
      const u = `em-k-${++emoteSvgSeq}`;
      return `<svg class="${cls}" viewBox="0 0 64 64" aria-hidden="true">
        <defs>
          <linearGradient id="${u}-face" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#8FD8FF"/>
            <stop offset="38%" stop-color="#FFE77A"/>
            <stop offset="100%" stop-color="#F2941D"/>
          </linearGradient>
        </defs>
        <circle cx="32" cy="32" r="27" fill="url(#${u}-face)" stroke="#241338" stroke-width="3.2"/>
        <path d="M15 21.5c2.2-2.6 5.2-3.7 8.4-3.2M49 21.5c-2.2-2.6-5.2-3.7-8.4-3.2" fill="none" stroke="#241338" stroke-width="2.7" stroke-linecap="round"/>
        <ellipse cx="22.5" cy="29.5" rx="6.2" ry="7.2" fill="#FFFDF8" stroke="#241338" stroke-width="2.4"/>
        <ellipse cx="41.5" cy="29.5" rx="6.2" ry="7.2" fill="#FFFDF8" stroke="#241338" stroke-width="2.4"/>
        <circle cx="22.5" cy="30" r="2.2" fill="#241338"/>
        <circle cx="41.5" cy="30" r="2.2" fill="#241338"/>
        <ellipse cx="32" cy="46" rx="6.8" ry="8.4" fill="#5D162C" stroke="#241338" stroke-width="2.6"/>
        <path d="M51 15c2.8 4 4.3 6.9 4.3 9.2a4.3 4.3 0 1 1-8.6 0c0-2.3 1.5-5.2 4.3-9.2Z" fill="#52C8FF" stroke="#241338" stroke-width="2.1" stroke-linejoin="round"/>
      </svg>`;
    },
  },
  {
    id: "boo",
    label: "嘘！",
    tone: "boo",
    renderSvg(cls) {
      const u = `em-b-${++emoteSvgSeq}`;
      return `<svg class="${cls}" viewBox="0 0 64 64" aria-hidden="true">
        <defs>
          <linearGradient id="${u}-hand" x1="20%" y1="0%" x2="80%" y2="100%">
            <stop offset="0%" stop-color="#FFF28A"/>
            <stop offset="55%" stop-color="#FFC229"/>
            <stop offset="100%" stop-color="#E87C14"/>
          </linearGradient>
          <linearGradient id="${u}-cuff" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#6A46B8"/>
            <stop offset="100%" stop-color="#38206E"/>
          </linearGradient>
        </defs>
        <path d="M9 19l4.5 6.5M5 27l5 5.5" stroke="#FF5C78" stroke-width="3.2" stroke-linecap="round"/>
        <rect x="44" y="13" width="12" height="24" rx="5" fill="url(#${u}-cuff)" stroke="#241338" stroke-width="2.8"/>
        <path d="M44 15H24.5a5.5 5.5 0 0 0-5.4 4.5l-2.6 13.8a5.5 5.5 0 0 0 5.4 6.5h4.2l-1.8 9.2a4.8 4.8 0 0 0 4.7 5.8h1.1c2.5 0 4.6-1.8 5.1-4.3l2.6-11.5H44Z" fill="url(#${u}-hand)" stroke="#241338" stroke-width="3" stroke-linejoin="round"/>
        <path d="M20.5 22.5h13.5M19 29h14M19.5 35h11.5" stroke="#B65B12" stroke-width="2.4" stroke-linecap="round"/>
      </svg>`;
    },
  },
];
const EMOTE_MAP = Object.fromEntries(EMOTES.map((e) => [e.id, e]));
const EMOTE_COOLDOWN_MS = 2500;
const EMOTE_TTL_MS = 2400;

let previewAudioCtx = null;
function playPreviewEmoteSfx(emoteId) {
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return;
    if (!previewAudioCtx) previewAudioCtx = new Ctor();
    if (previewAudioCtx.state === "suspended") void previewAudioCtx.resume();
    const ctx = previewAudioCtx;
    const now = ctx.currentTime;
    const tone = (type, f0, f1, t0, dur, vol) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(f0, now + t0);
      if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(f1, now + t0 + dur);
      gain.gain.setValueAtTime(0.0001, now + t0);
      gain.gain.linearRampToValueAtTime(vol, now + t0 + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + t0 + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + t0);
      osc.stop(now + t0 + dur + 0.02);
    };
    if (emoteId === "nice") {
      tone("sine", 523.25, 523.25, 0, 0.12, 0.14);
      tone("sine", 659.25, 659.25, 0.07, 0.13, 0.14);
      tone("triangle", 783.99, 1046.5, 0.14, 0.2, 0.15);
    } else if (emoteId === "smug") {
      tone("triangle", 392, 466.16, 0, 0.12, 0.14);
      tone("triangle", 493.88, 523.25, 0.13, 0.2, 0.16);
    } else if (emoteId === "shock") {
      tone("sine", 300, 920, 0, 0.16, 0.15);
      tone("triangle", 980, 740, 0.16, 0.14, 0.12);
    } else if (emoteId === "boo") {
      tone("sawtooth", 311.13, 293.66, 0, 0.17, 0.08);
      tone("sawtooth", 277.18, 220, 0.17, 0.28, 0.09);
    }
  } catch {
    // ignore preview audio errors
  }
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

/** 正统 UNO 玩法牌：黑底无色牌、零扑克花色角标 */
function renderCardInner(node, spec) {
  node.innerHTML = "";
  if (spec === "back") {
    node.dataset.color = "back";
    node.append(el("span", "card-back-mark", "UNO"));
    return;
  }
  const [color, rawRank] = spec.split(":");
  const displayRank = FACE_ICON[rawRank] || rawRank;
  node.dataset.color = color;
  const word = displayRank.length > 1 && !displayRank.startsWith("+");

  const makeCorner = (extraCls) => {
    const corner = el("span", extraCls ? `card-corner ${extraCls}` : "card-corner");
    if (color === "W") {
      if (rawRank === "+4") corner.textContent = "+4";
      else corner.append(el("span", "wild-pip"));
    } else {
      corner.textContent = displayRank;
    }
    return corner;
  };

  node.append(
    makeCorner(""),
    el("strong", word ? "card-face card-face--word" : "card-face", displayRank),
    makeCorner("card-corner--end"),
  );
}

/** 技能卡：扑克花色 ♠ ♥ ♦ ♣ 专属 */
function buildSkillCard(id, full = false) {
  const s = SKILLS[id];
  const card = el("span", "skill-card");
  card.dataset.suit = s.suit;
  const artBox = el("span", "skill-art");
  const art = el("span", "art");
  art.dataset.art = id;
  artBox.append(art);
  const emb = el("span", "skill-emblem", s.glyph);
  emb.append(el("b", "", s.rank));
  card.append(artBox, emb, el("strong", "skill-name", s.name), el("span", "skill-tag", s.tag));
  if (full) card.append(el("p", "skill-full-rule", s.rule));
  return card;
}

document.querySelectorAll("[data-card]").forEach((n) => renderCardInner(n, n.dataset.card));
document.querySelectorAll("[data-skill-card]").forEach((n) => n.append(buildSkillCard(n.dataset.skillCard, false)));

// ────────────────────────────────────── 弹层与裸卡直出
function openModal(id) {
  document.querySelectorAll(".modal-layer").forEach((m) => (m.hidden = m.id !== id));
}
function closeModals() {
  document.querySelectorAll(".modal-layer").forEach((m) => (m.hidden = true));
}
document.querySelectorAll("[data-open-modal]").forEach((btn) => {
  btn.addEventListener("click", () => openModal(btn.dataset.openModal));
});
document.querySelectorAll("[data-close-modal]").forEach((btn) => {
  btn.addEventListener("click", closeModals);
});
document.querySelectorAll(".modal-layer").forEach((layer) => {
  layer.addEventListener("click", (e) => {
    if (e.target === layer) closeModals();
  });
});

const nakedLayer = document.getElementById("naked-inspect");
const nakedOwner = document.getElementById("naked-owner");
const nakedCardWrap = document.getElementById("naked-card-wrap");
const nakedStatusBox = document.getElementById("naked-status-box");

function openNakedSkill({ owner, skillId, statuses }) {
  if (!nakedLayer || !nakedCardWrap) return;
  if (nakedOwner) {
    if (owner) {
      nakedOwner.hidden = false;
      nakedOwner.innerHTML = `<span class="avatar art" data-art="${owner.art}"></span><strong>${owner.name}</strong>`;
    } else {
      nakedOwner.hidden = true;
    }
  }
  if (skillId && SKILLS[skillId]) {
    nakedCardWrap.replaceChildren(buildSkillCard(skillId, true));
  } else {
    const back = el("div", "skill-card");
    back.style.padding = "34px 16px";
    back.style.background = "linear-gradient(155deg,#3b2669,#1d123d)";
    back.style.color = "var(--gold-hi)";
    back.innerHTML = `<div style="font-size:44px;margin-bottom:8px">✦</div><strong style="font-size:18px">技能未亮出</strong>`;
    nakedCardWrap.replaceChildren(back);
  }
  if (nakedStatusBox) {
    nakedStatusBox.innerHTML = "";
    (statuses || []).forEach((st) => nakedStatusBox.append(el("span", `status-pill status-pill--${st.kind}`, st.text)));
  }
  nakedLayer.hidden = false;
}
nakedLayer?.addEventListener("click", (e) => {
  if (e.target === nakedLayer) nakedLayer.hidden = true;
});
document.querySelectorAll("[data-inspect-seat]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const p = SEAT_PROFILES[btn.dataset.inspectSeat];
    if (p) openNakedSkill({ owner: { name: p.name, art: p.art }, skillId: p.skillId, statuses: p.statuses });
  });
});
document.querySelectorAll("[data-inspect-skill]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const id = btn.dataset.inspectSkill;
    if (SKILLS[id]) openNakedSkill({ owner: null, skillId: id, statuses: [] });
  });
});

document.querySelectorAll("[data-tab]").forEach((tab) => {
  tab.addEventListener("click", () => {
    const target = tab.dataset.tab;
    document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("is-active", b === tab));
    document.querySelectorAll("[data-tab-panel]").forEach((p) => (p.hidden = p.dataset.tabPanel !== target));
  });
});

// ────────────────────────────────────── 大厅 / 等候室 / 图鉴 / 结算
document.querySelectorAll("[data-mode]").forEach((card) => {
  card.addEventListener("click", () => {
    document.querySelectorAll("[data-mode]").forEach((c) => {
      const sel = c === card;
      c.classList.toggle("is-selected", sel);
      c.setAttribute("aria-checked", String(sel));
    });
  });
});
const roomCodeInput = document.getElementById("room-code");
const joinSubmit = document.getElementById("join-submit");
roomCodeInput?.addEventListener("input", () => {
  roomCodeInput.value = roomCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const ok = roomCodeInput.value.length === 6;
  joinSubmit?.setAttribute("aria-disabled", String(!ok));
  if (joinSubmit) joinSubmit.style.opacity = ok ? "1" : "0.45";
});

const copyBtn = document.getElementById("copy-code-btn");
copyBtn?.addEventListener("click", () => {
  copyBtn.textContent = "已复制 ✓";
  setTimeout(() => (copyBtn.textContent = "复制邀请"), 1200);
});
const readyToggle = document.getElementById("ready-toggle");
let isReady = true;
readyToggle?.addEventListener("click", () => {
  isReady = !isReady;
  readyToggle.textContent = isReady ? "已准备 ✓" : "点击准备";
  readyToggle.classList.toggle("btn--indigo", isReady);
  readyToggle.classList.toggle("btn--ghost", !isReady);
});
document.querySelector("[data-kick-bot]")?.addEventListener("click", (e) => {
  e.target.closest("[data-bot-seat]")?.remove();
});
document.getElementById("add-bot-btn")?.addEventListener("click", (e) => {
  const seat = el("div", "lobby-seat is-ready");
  seat.innerHTML =
    '<span class="seat-badge seat-badge--bot">AI</span><span class="avatar art" data-art="elite"></span><strong>青霜·AI</strong><span class="seat-state">已就绪</span>';
  e.currentTarget.replaceWith(seat);
});

document.querySelectorAll("[data-suit-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const suit = btn.dataset.suitFilter;
    document.querySelectorAll("[data-suit-filter]").forEach((b) => {
      b.classList.toggle("btn--gold", b === btn);
      b.classList.toggle("btn--ghost", b !== btn);
    });
    document.querySelectorAll("#gallery-grid .gallery-btn").forEach((item) => {
      item.hidden = suit !== "all" && item.dataset.suit !== suit;
    });
  });
});

const RESULT_PRESETS = {
  win:  { title: "大获全胜!", art: "steadfast",  chip: "凛",   counts: [0, 2, 4, 5], winSeat: 0, seal: true },
  loss: { title: "惜败一筹",  art: "bloodthorn", chip: "老白", counts: [3, 2, 4, 0], winSeat: 3, seal: false },
  draw: { title: "势均力敌",  art: "sage",       chip: "平局", counts: [5, 2, 4, 6], winSeat: -1, seal: false },
};
document.querySelectorAll("[data-set-result]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const key = btn.dataset.setResult;
    const p = RESULT_PRESETS[key];
    document.body.dataset.result = key;
    document.getElementById("result-bg")?.classList.toggle("env-backdrop--win", key === "win");
    const h1 = document.getElementById("result-headline");
    if (h1) h1.textContent = p.title;
    const art = document.getElementById("medal-art");
    if (art) art.dataset.art = p.art;
    const chip = document.getElementById("medal-chip");
    if (chip) chip.textContent = p.chip;
    const seal = document.getElementById("seal-unlock");
    if (seal) seal.hidden = !p.seal;
    document.querySelectorAll("[data-r-seat]").forEach((row) => {
      const i = Number(row.dataset.rSeat);
      row.classList.toggle("is-winner", i === p.winSeat);
      const cnt = row.querySelector("[data-r-count]");
      if (cnt) cnt.textContent = String(p.counts[i]);
    });
    closeModals();
  });
});

// ────────────────────────────────────── 牌桌核心交互
const handArc = document.getElementById("hand-arc");
const handViewport = document.getElementById("hand-viewport");
const handRail = document.getElementById("hand-rail");
const floatCta = document.getElementById("float-cta");
const topCardEl = document.getElementById("top-card");
const topPileBtn = document.getElementById("top-pile-btn");
const colorBeacon = document.getElementById("color-beacon");
const turnToast = document.getElementById("turn-toast");
const arenaRing = document.getElementById("arena-ring");

if (handArc && handViewport && handRail) {
  let scene = "turn";
  let selfSealed = false;
  let drawCount = 132;
  let pickedIds = [];
  let pendingWildCard = null;

  let hand = [
    { id: "c1", spec: "R:3", playable: ["turn"] },
    { id: "c2", spec: "R:5", playable: ["turn", "multi"] },
    { id: "c3", spec: "B:5", playable: ["multi"] },
    { id: "c4", spec: "Y:5", playable: ["multi"] },
    { id: "c5", spec: "G:5", playable: ["multi"] },
    { id: "c6", spec: "W:变色", playable: ["turn"] },
    { id: "c7", spec: "W:+4", playable: ["turn", "penalty"] },
  ];

  let punishChain = [
    { who: "老白", draw: 4, color: "R", init: true },
    { who: "阿柴", draw: 4, color: "R", init: false },
  ];
  let penaltyTimer = null;
  let penaltyEndAt = 0;
  const PENALTY_DURATION_MS = 10_000;

  /** 根据手牌横滑位置动态控制左右边缘渐变提示 */
  function updateScrollFades() {
    const maxScroll = handViewport.scrollWidth - handViewport.clientWidth;
    handRail.classList.toggle("can-left", handViewport.scrollLeft > 4);
    handRail.classList.toggle("can-right", maxScroll - handViewport.scrollLeft > 4);
  }

  /** 鼠标滚轮直接驱动手牌横向滚动，并严格阻止页面竖向误滚 */
  handViewport.addEventListener(
    "wheel",
    (e) => {
      const canScrollX = handViewport.scrollWidth > handViewport.clientWidth + 1;
      if (!canScrollX) return;
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (delta !== 0) {
        e.preventDefault();
        handViewport.scrollLeft += delta;
        updateScrollFades();
      }
    },
    { passive: false },
  );
  handViewport.addEventListener("scroll", updateScrollFades, { passive: true });
  window.addEventListener("resize", updateScrollFades);

  function flashToast(text) {
    if (!turnToast) return;
    turnToast.textContent = text;
    turnToast.classList.remove("is-flash");
    void turnToast.offsetWidth;
    turnToast.classList.add("is-flash");
  }

  function setActiveColor(color) {
    const [c, glow] = COLOR_TOKENS[color] || COLOR_TOKENS.R;
    document.documentElement.style.setProperty("--active-suit", c);
    document.documentElement.style.setProperty("--active-suit-glow", glow);
    if (colorBeacon) colorBeacon.style.background = c;
  }

  function slamTopCard(spec, chosenColor) {
    renderCardInner(topCardEl, spec);
    const c = chosenColor || spec.split(":")[0];
    if (c !== "W") setActiveColor(c);
    topPileBtn.classList.remove("is-slam");
    void topPileBtn.offsetWidth;
    topPileBtn.classList.add("is-slam");
  }

  function openColorWheel(cardObj) {
    pendingWildCard = cardObj;
    document.body.classList.add("has-wheel");
  }
  function closeColorWheel() {
    pendingWildCard = null;
    document.body.classList.remove("has-wheel");
  }

  function renderPunishChain() {
    const total = punishChain.reduce((sum, s) => sum + s.draw, 0);
    const orb = document.getElementById("penalty-orb");
    const acceptBtn = document.getElementById("accept-penalty-btn");
    const track = document.getElementById("punish-chain-track");
    if (orb) orb.textContent = `+${total}`;
    if (acceptBtn) acceptBtn.textContent = `吃下 ${total} 张`;
    if (track) {
      track.innerHTML = "";
      punishChain.forEach((seg, idx) => {
        if (idx > 0) track.append(el("span", "chain-arrow", "›"));
        const chip = el("span", seg.init ? "chain-seg chain-seg--init" : "chain-seg");
        const dot = el("i", "chain-dot");
        dot.style.setProperty("--seg-c", COLOR_TOKENS[seg.color][0]);
        chip.append(dot, `${seg.who} +${seg.draw}`);
        track.append(chip);
      });
    }
  }

  function stopPenaltyCountdown() {
    if (penaltyTimer) {
      clearInterval(penaltyTimer);
      penaltyTimer = null;
    }
  }

  function eatPenalty(byTimeout = false) {
    stopPenaltyCountdown();
    const total = punishChain.reduce((sum, s) => sum + s.draw, 0);
    ["B:2", "G:6", "Y:9"].forEach((spec, idx) => {
      hand.push({ id: `p${Date.now()}${idx}`, spec, playable: ["turn"] });
    });
    drawCount = Math.max(0, drawCount - total);
    document.getElementById("draw-count").textContent = String(drawCount);
    flashToast(byTimeout ? `超时 · 自动吃下 +${total}!` : `吃下 +${total}!`);
    setScene("turn");
  }

  function startPenaltyCountdown() {
    stopPenaltyCountdown();
    penaltyEndAt = Date.now() + PENALTY_DURATION_MS;
    const bar = document.getElementById("penalty-bar");
    const secEl = document.getElementById("penalty-sec");
    const tick = () => {
      const left = Math.max(0, penaltyEndAt - Date.now());
      const ratio = left / PENALTY_DURATION_MS;
      if (bar) bar.style.transform = `scaleX(${ratio.toFixed(3)})`;
      if (secEl) secEl.textContent = `${Math.ceil(left / 1000)}s`;
      if (left <= 0) eatPenalty(true);
    };
    tick();
    penaltyTimer = setInterval(tick, 100);
  }

  function playOutCard(cardObj, chosenColor) {
    hand = hand.filter((x) => x.id !== cardObj.id);
    pickedIds = [];
    slamTopCard(cardObj.spec, chosenColor);
    if (scene === "penalty") {
      stopPenaltyCountdown();
      const add = cardObj.spec.endsWith("+4") ? 4 : 2;
      const c = chosenColor || cardObj.spec.split(":")[0];
      punishChain.push({ who: "凛", draw: add, color: c === "W" ? "R" : c, init: false });
      const total = punishChain.reduce((s, x) => s + x.draw, 0);
      flashToast(`成功叠加 · 累计 +${total}!`);
      setScene("turn");
    } else {
      renderHand();
    }
  }

  /**
   * 渲染折叠手牌：每张牌恒定露出约 1/3（CSS margin-left: -0.64 * cw），
   * 张数多时保持轻展平横向滚动 + 边缘渐变提示，绝不挤成一团也不触发竖滑！
   */
  function renderHand() {
    handArc.innerHTML = "";
    const n = hand.length;
    const maxAngle = n > 8 ? 0 : Math.min(8, n * 1.2);

    hand.forEach((cardObj, i) => {
      const btn = el("button", "play-card hand-card");
      btn.type = "button";
      renderCardInner(btn, cardObj.spec);

      const canPlay = cardObj.playable.includes(scene);
      btn.disabled = !canPlay;

      const ratio = n <= 1 ? 0 : (i / (n - 1)) * 2 - 1;
      const tilt = n > 8 ? "0" : (ratio * maxAngle).toFixed(1);
      const lift = n > 8 ? 0 : Math.round(ratio * ratio * 5);
      btn.style.setProperty("--tilt", `${tilt}deg`);
      btn.style.setProperty("--lift", `${lift}px`);

      const pickPos = pickedIds.indexOf(cardObj.id);
      if (pickPos !== -1) {
        btn.classList.add("is-picked");
        if (scene === "multi") btn.append(el("span", "pick-index", String(pickPos + 1)));
      }

      btn.addEventListener("click", () => {
        if (scene === "multi") {
          pickedIds = pickPos !== -1 ? pickedIds.filter((id) => id !== cardObj.id) : [...pickedIds, cardObj.id];
          renderHand();
          return;
        }
        if (pickPos !== -1) {
          if (cardObj.spec.startsWith("W:")) openColorWheel(cardObj);
          else playOutCard(cardObj);
        } else {
          pickedIds = [cardObj.id];
          renderHand();
        }
      });

      handArc.append(btn);
    });

    renderFloatCta();
    requestAnimationFrame(updateScrollFades);
  }

  function renderFloatCta() {
    floatCta.innerHTML = "";
    if (scene === "multi" && pickedIds.length >= 2) {
      const confirm = el("button", "btn btn--gold btn--sm", `并列出 ${pickedIds.length} 张`);
      confirm.type = "button";
      confirm.addEventListener("click", () => {
        const chosen = hand.filter((x) => pickedIds.includes(x.id));
        if (chosen.length === 4) {
          openColorWheel(chosen[0]);
        } else {
          hand = hand.filter((x) => !pickedIds.includes(x.id));
          pickedIds = [];
          slamTopCard(chosen[0].spec);
          setScene("turn");
        }
      });
      floatCta.append(confirm);
      return;
    }

    if ((scene === "turn" || scene === "penalty") && pickedIds.length === 1) {
      const cardObj = hand.find((x) => x.id === pickedIds[0]);
      if (!cardObj) return;
      const go = el("button", "btn btn--gold btn--sm", scene === "penalty" ? "叠加 +4!" : "出牌");
      go.type = "button";
      go.addEventListener("click", () => {
        if (cardObj.spec.startsWith("W:")) openColorWheel(cardObj);
        else playOutCard(cardObj);
      });
      floatCta.append(go);
    }
  }

  function setScene(next) {
    stopPenaltyCountdown();
    scene = next;
    pickedIds = [];
    closeColorWheel();
    document.body.dataset.scene = next;

    document.querySelectorAll(".opp").forEach((o) => {
      o.classList.toggle("is-acting", next === "wait" && o.dataset.seat === "west");
    });

    const isSelfTurn = next === "turn" || next === "multi";
    document.getElementById("self-skill-dock")?.classList.toggle("is-my-turn", isSelfTurn);
    document.getElementById("draw-pile-btn")?.classList.toggle("is-drawable", next === "turn");

    const castBtn = document.getElementById("cast-skill-btn");
    if (castBtn) castBtn.disabled = selfSealed || next !== "turn";

    if (next === "penalty") {
      punishChain = [
        { who: "老白", draw: 4, color: "R", init: true },
        { who: "阿柴", draw: 4, color: "R", init: false },
      ];
      if (!hand.some((c) => c.spec === "W:+4")) {
        hand.push({ id: `w4-${Date.now()}`, spec: "W:+4", playable: ["turn", "penalty"] });
      }
      slamTopCard("W:+4", "R");
      renderPunishChain();
      startPenaltyCountdown();
    } else if (next === "turn") {
      flashToast("你的回合!");
    } else if (next === "multi") {
      flashToast("并列多选");
    }
    renderHand();
  }

  document.querySelectorAll("[data-pick-color]").forEach((petal) => {
    petal.addEventListener("click", () => {
      const color = petal.dataset.pickColor;
      if (!pendingWildCard) return;
      const target = pendingWildCard;
      closeColorWheel();
      if (scene === "multi") {
        hand = hand.filter((x) => !pickedIds.includes(x.id));
        pickedIds = [];
        slamTopCard(target.spec, color);
        setScene("turn");
      } else {
        playOutCard(target, color);
      }
    });
  });

  document.getElementById("focus-scrim")?.addEventListener("click", () => {
    if (document.body.classList.contains("has-wheel")) closeColorWheel();
  });

  document.getElementById("draw-pile-btn")?.addEventListener("click", () => {
    if (scene !== "turn") return;
    drawCount = Math.max(0, drawCount - 1);
    document.getElementById("draw-count").textContent = String(drawCount);
    hand.push({ id: `d${Date.now()}`, spec: "R:9", playable: ["turn"] });
    flashToast("+1 摸牌");
    renderHand();
  });

  document.getElementById("accept-penalty-btn")?.addEventListener("click", () => eatPenalty(false));
  document.getElementById("reroll-btn")?.addEventListener("click", () => {
    ["die-1", "die-2"].forEach((id) => {
      const d = document.getElementById(id);
      if (!d) return;
      d.textContent = String(Math.floor(Math.random() * 3));
      d.style.animation = "none";
      void d.offsetWidth;
      d.style.animation = "";
    });
  });
  document.getElementById("pass-dice-btn")?.addEventListener("click", () => setScene("turn"));

  const selfDock = document.getElementById("self-skill-dock");
  const castBtn = document.getElementById("cast-skill-btn");
  const selfBadges = document.getElementById("self-badges");
  castBtn?.addEventListener("click", () => {
    if (!selfSealed) flashToast("♠1 恒心 · 弃1摸1!");
  });

  document.getElementById("toggle-self-seal-btn")?.addEventListener("click", () => {
    selfSealed = !selfSealed;
    selfDock?.classList.toggle("is-sealed", selfSealed);
    if (castBtn) {
      castBtn.disabled = selfSealed || scene !== "turn";
      castBtn.textContent = selfSealed ? "已封印" : "发动";
    }
    SEAT_PROFILES.self.statuses = selfSealed
      ? [{ kind: "seal", text: "⛓ 被老白血棘封印 · 发起惩罚解封" }, { kind: "mark", text: "盗 2" }]
      : [{ kind: "mark", text: "盗 2" }];
    if (selfBadges) {
      selfBadges.innerHTML = selfSealed
        ? '<span class="status-pill status-pill--seal">⛓ 封印</span><span class="status-pill status-pill--mark">盗 2</span>'
        : '<span class="status-pill status-pill--mark">盗 2</span>';
    }
    closeModals();
    flashToast(selfSealed ? "⛓ 技能被封印" : "解封!");
  });

  document.getElementById("catch-uno-btn")?.addEventListener("click", (e) => {
    e.currentTarget.hidden = true;
    flashToast("抓到小满! +2");
  });
  document.getElementById("uno-btn")?.addEventListener("click", () => flashToast("UNO!!"));

  document.querySelectorAll("[data-set-scene]").forEach((btn) => {
    btn.addEventListener("click", () => {
      closeModals();
      setScene(btn.dataset.setScene);
    });
  });

  document.getElementById("flip-dir-btn")?.addEventListener("click", () => {
    const nextDir = document.body.dataset.dir === "1" ? "-1" : "1";
    document.body.dataset.dir = nextDir;
    arenaRing?.classList.add("is-reversing");
    setTimeout(() => arenaRing?.classList.remove("is-reversing"), 900);
    closeModals();
    flashToast(nextDir === "1" ? "↻ 顺时针" : "↺ 逆时针");
  });

  document.getElementById("add-cards-btn")?.addEventListener("click", () => {
    const extras = ["B:2", "G:8", "Y:4", "R:+2", "B:rev", "Y:skip", "G:1", "R:9"];
    extras.forEach((spec, idx) => hand.push({ id: `x${Date.now()}${idx}`, spec, playable: ["turn"] }));
    closeModals();
    renderHand();
  });

  document.querySelectorAll("[data-draft]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.draft;
      document.querySelectorAll("[data-draft]").forEach((b) => b.classList.toggle("is-selected", b === btn));
      const sum = document.getElementById("draft-summary");
      if (sum && SKILLS[id]) sum.textContent = SKILLS[id].rule;
    });
  });

  // ────────────────────────────────────── 快捷表情系统（4 预设 + 方向气泡 + 冷却 + 静音）
  const dockEl = document.querySelector(".dock");
  const emoteToggleBtn = document.getElementById("emote-toggle-btn");
  const emoteTray = document.getElementById("emote-tray");
  const emoteTrayGrid = document.getElementById("emote-tray-grid");
  const emoteMuteBtn = document.getElementById("emote-mute-btn");
  const emoteCdBadge = document.getElementById("emote-cd-badge");

  let emotesMuted = false;
  let emoteCooldownUntil = 0;
  let emoteCdInterval = null;
  const seatEmoteTimers = new Map();

  function syncDockEmoteLayer() {
    const trayOpen = emoteTray && !emoteTray.hidden;
    const selfSlot = document.querySelector('[data-emote-slot="self"]');
    const selfHasBubble = Boolean(selfSlot && selfSlot.childElementCount > 0);
    dockEl?.classList.toggle("has-emote-ui", Boolean(trayOpen || selfHasBubble));
  }

  function setEmoteTrayOpen(open) {
    if (!emoteTray || !emoteToggleBtn) return;
    emoteTray.hidden = !open;
    emoteToggleBtn.classList.toggle("is-open", open);
    emoteToggleBtn.setAttribute("aria-expanded", String(open));
    syncDockEmoteLayer();
  }

  function startEmoteCooldown() {
    emoteCooldownUntil = Date.now() + EMOTE_COOLDOWN_MS;
    if (emoteCdInterval) clearInterval(emoteCdInterval);
    const tick = () => {
      const rem = emoteCooldownUntil - Date.now();
      if (rem <= 0) {
        clearInterval(emoteCdInterval);
        emoteCdInterval = null;
        emoteToggleBtn?.classList.remove("is-cooling");
        if (emoteCdBadge) {
          emoteCdBadge.hidden = true;
          emoteCdBadge.textContent = "";
        }
        return;
      }
      emoteToggleBtn?.classList.add("is-cooling");
      if (emoteCdBadge) {
        emoteCdBadge.hidden = false;
        emoteCdBadge.textContent = `${Math.ceil(rem / 1000)}`;
      }
    };
    tick();
    emoteCdInterval = setInterval(tick, 120);
  }

  function showSeatEmote(seat, emoteId) {
    if (emotesMuted && seat !== "self") return;
    const def = EMOTE_MAP[emoteId];
    const slot = document.querySelector(`[data-emote-slot="${seat}"]`);
    if (!def || !slot) return;

    const prev = seatEmoteTimers.get(seat);
    if (prev) {
      clearTimeout(prev.leaveTimer);
      clearTimeout(prev.removeTimer);
    }

    const oppEl = slot.closest(".opp");
    oppEl?.classList.add("has-emote");

    slot.innerHTML = "";
    const bubble = el("div", "emote-bubble");
    bubble.innerHTML = `${def.renderSvg("emote-bubble-icon")}<span class="emote-bubble-text">${def.label}</span>`;
    slot.append(bubble);
    playPreviewEmoteSfx(emoteId);
    if (seat === "self") syncDockEmoteLayer();

    const leaveTimer = setTimeout(() => {
      bubble.classList.add("is-leaving");
    }, EMOTE_TTL_MS - 220);

    const removeTimer = setTimeout(() => {
      if (slot.contains(bubble)) slot.innerHTML = "";
      oppEl?.classList.remove("has-emote");
      seatEmoteTimers.delete(seat);
      if (seat === "self") syncDockEmoteLayer();
    }, EMOTE_TTL_MS);

    seatEmoteTimers.set(seat, { leaveTimer, removeTimer });
  }

  if (emoteTrayGrid) {
    EMOTES.forEach((em) => {
      const btn = el("button", "emote-slot-btn");
      btn.type = "button";
      btn.setAttribute("role", "menuitem");
      btn.dataset.sendEmote = em.id;
      btn.innerHTML = `${em.renderSvg("emote-slot-icon")}<span class="emote-slot-label">${em.label}</span>`;
      btn.addEventListener("click", () => {
        if (Date.now() < emoteCooldownUntil) return;
        setEmoteTrayOpen(false);
        showSeatEmote("self", em.id);
        startEmoteCooldown();
      });
      emoteTrayGrid.append(btn);
    });
  }

  emoteToggleBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (Date.now() < emoteCooldownUntil) return;
    setEmoteTrayOpen(Boolean(emoteTray?.hidden));
  });

  emoteMuteBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    emotesMuted = !emotesMuted;
    emoteMuteBtn.classList.toggle("is-muted", emotesMuted);
    emoteMuteBtn.setAttribute("aria-pressed", String(emotesMuted));
    emoteMuteBtn.setAttribute("aria-label", emotesMuted ? "已屏蔽对手表情，点击开启" : "屏蔽对手表情");
    emoteMuteBtn.title = emotesMuted ? "已屏蔽对手表情，点击开启" : "屏蔽对手表情";
    emoteToggleBtn?.classList.toggle("is-muted", emotesMuted);
    if (emotesMuted) {
      ["north", "west", "east"].forEach((s) => {
        const slot = document.querySelector(`[data-emote-slot="${s}"]`);
        if (slot) slot.innerHTML = "";
        slot?.closest(".opp")?.classList.remove("has-emote");
      });
    }
    flashToast(emotesMuted ? "已屏蔽对手表情" : "已开启对手表情");
  });

  document.addEventListener("click", (e) => {
    if (emoteTray && !emoteTray.hidden && !e.target.closest("#emote-trigger-wrap")) {
      setEmoteTrayOpen(false);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && emoteTray && !emoteTray.hidden) {
      setEmoteTrayOpen(false);
    }
  });

  document.getElementById("demo-opp-emote-btn")?.addEventListener("click", () => {
    closeModals();
    if (emotesMuted) {
      flashToast("当前已屏蔽对手表情");
      return;
    }
    const seats = ["north", "west", "east"];
    const seat = seats[Math.floor(Math.random() * seats.length)];
    const em = EMOTES[Math.floor(Math.random() * EMOTES.length)];
    showSeatEmote(seat, em.id);
  });

  document.getElementById("demo-all-emote-btn")?.addEventListener("click", () => {
    closeModals();
    const pairs = [
      ["north", "shock"],
      ["west", "boo"],
      ["east", "smug"],
      ["self", "nice"],
    ];
    pairs.forEach(([seat, id], idx) => {
      setTimeout(() => showSeatEmote(seat, id), idx * 140);
    });
  });

  setActiveColor("R");
  renderHand();
}
