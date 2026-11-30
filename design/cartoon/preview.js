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

  setActiveColor("R");
  renderHand();
}
