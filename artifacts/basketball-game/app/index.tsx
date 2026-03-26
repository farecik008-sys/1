import React, { useRef, useState, useEffect, useCallback } from "react";
import {
  View,
  StyleSheet,
  PanResponder,
  Text,
  TouchableOpacity,
  StatusBar,
  Platform,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withSequence,
  withTiming,
  runOnJS,
} from "react-native-reanimated";
import Svg, {
  Circle, Rect, Line, Path, Ellipse,
  Defs, RadialGradient, Stop, LinearGradient, G,
} from "react-native-svg";
import * as Haptics from "expo-haptics";
import Colors from "@/constants/colors";

// ─── Constants ────────────────────────────────────────────────────────────────
const BALL_R = 20;
const HOOP_W = 76;
const RIM_H = 7;
const GRAVITY = 0.42;
const TICK_MS = 16;
const MAX_LIVES = 5;
const TRAIL_LEN = 28;
const CAM_LERP = 0.072;
const HOOP_SCREEN_FRAC = 0.38; // hoop sits here after scoring
const HOOP_SPACING_FRAC = 0.30; // next hoop this fraction of SH above

type Phase = "idle" | "aiming" | "shooting" | "scored" | "gameover";

interface Particle {
  id: number; wx: number; wy: number;
  vx: number; vy: number; life: number; maxLife: number;
  color: string; size: number; type: "dot" | "spark" | "ring";
}
interface TrailPt { wx: number; wy: number; age: number; }
interface Star { x: number; wy: number; r: number; a: number; speed: number; }

// ─── Combo helpers ────────────────────────────────────────────────────────────
function comboMult(c: number) {
  if (c >= 10) return 5; if (c >= 6) return 3; if (c >= 3) return 2; return 1;
}
function comboLabel(c: number) {
  if (c >= 10) return "UNSTOPPABLE!"; if (c >= 6) return "ON FIRE!";
  if (c >= 3) return "COMBO"; return "";
}
// Ball glow intensity 0-1
function glowLevel(c: number) { return Math.min(c / 8, 1); }
// Trail / ball color at combo level
function ballColors(c: number, isFire: boolean) {
  if (isFire || c >= 6) return { top: "#FFE060", mid: "#FF4400", bot: "#880000" };
  if (c >= 3) return { top: "#FFCC55", mid: "#E84A00", bot: "#6A2000" };
  return { top: "#FFAA55", mid: "#E06320", bot: "#5C2200" };
}

function nextHoopX(prev: number, idx: number, sw: number) {
  const m = 80, u = sw - m * 2;
  const seg = idx % 3;
  if (seg === 0) return m + Math.random() * u * 0.38;
  if (seg === 1) return sw - m - Math.random() * u * 0.38;
  return m + u * 0.25 + Math.random() * u * 0.5;
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function GameScreen() {
  const insets = useSafeAreaInsets();
  const topPad = Platform.OS === "web" ? 0 : insets.top;
  const botPad = Platform.OS === "web" ? 0 : insets.bottom;
  const dims = useWindowDimensions();
  const SW = dims.width, SH = dims.height;
  const sizeKnown = SW > 0 && SH > 0;
  const swRef = useRef(SW); const shRef = useRef(SH);
  useEffect(() => { swRef.current = SW; shRef.current = SH; }, [SW, SH]);

  // ── UI state ─────────────────────────────────────────────────────────────
  const [phase, setPhase] = useState<Phase>("idle");
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(0);
  const [lives, setLives] = useState(MAX_LIVES);
  const [height, setHeight] = useState(0);
  const [popMsg, setPopMsg] = useState<string | null>(null);
  const [nearMissVis, setNearMissVis] = useState(false);
  const [, redraw] = useState(0);
  const forceRedraw = useCallback(() => redraw(n => n + 1), []);

  // ── Game refs ─────────────────────────────────────────────────────────────
  const phaseRef = useRef<Phase>("idle");
  const bwx = useRef(0); const bwy = useRef(0);
  const bvx = useRef(0); const bvy = useRef(0);
  const camY = useRef(0); const camTarget = useRef(0);
  const hoopX = useRef(0); const hoopWY = useRef(0); const hoopId = useRef(0);
  const scoreR = useRef(0); const comboR = useRef(0);
  const livesR = useRef(MAX_LIVES); const heightR = useRef(0);
  const particlesR = useRef<Particle[]>([]);
  const trailR = useRef<TrailPt[]>([]);
  const pIdR = useRef(0); const fireR = useRef(false);
  const nearMissLock = useRef(false);
  const aimStart = useRef({ x: 0, y: 0 });
  const aimCur = useRef({ x: 0, y: 0 });
  const loopRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const popTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const starsRef = useRef<Star[]>([]);
  const tickRef = useRef(0); // frame counter for animations

  // ── Stars ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!sizeKnown) return;
    starsRef.current = Array.from({ length: 140 }, () => ({
      x: Math.random() * swRef.current,
      wy: Math.random() * shRef.current * 12,
      r: Math.random() * 2.2 + 0.2,
      a: Math.random() * 0.55 + 0.1,
      speed: Math.random() * 0.15 + 0.05,
    }));
  }, [sizeKnown]);

  // ── Reanimated ────────────────────────────────────────────────────────────
  const shX = useSharedValue(0); const shY = useSharedValue(0);
  const scScale = useSharedValue(1);
  const popOp = useSharedValue(0); const nmOp = useSharedValue(0);
  const comboScale = useSharedValue(1);

  const containerStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: shX.value }, { translateY: shY.value }],
  }));
  const scoreStyle = useAnimatedStyle(() => ({ transform: [{ scale: scScale.value }] }));
  const popStyle = useAnimatedStyle(() => ({ opacity: popOp.value }));
  const nmStyle = useAnimatedStyle(() => ({ opacity: nmOp.value }));
  const comboStyle = useAnimatedStyle(() => ({ transform: [{ scale: comboScale.value }] }));

  const doShake = useCallback((strong: boolean) => {
    const m = strong ? 11 : 5;
    shX.value = withSequence(
      withTiming(m, { duration: 36 }), withTiming(-m, { duration: 36 }),
      withTiming(m * 0.5, { duration: 30 }), withTiming(0, { duration: 28 })
    );
    if (strong) shY.value = withSequence(
      withTiming(-8, { duration: 36 }), withTiming(6, { duration: 36 }),
      withTiming(0, { duration: 30 })
    );
  }, []);

  const doScorePop = useCallback(() => {
    scScale.value = withSequence(
      withSpring(1.65, { damping: 3, stiffness: 420 }),
      withSpring(1, { damping: 10 })
    );
  }, []);

  const doComboPop = useCallback(() => {
    comboScale.value = withSequence(
      withSpring(1.4, { damping: 4, stiffness: 500 }),
      withSpring(1, { damping: 12 })
    );
  }, []);

  const showPopup = useCallback((msg: string) => {
    setPopMsg(msg);
    popOp.value = withSequence(
      withTiming(1, { duration: 120 }),
      withTiming(1, { duration: 600 }),
      withTiming(0, { duration: 250 })
    );
    if (popTimer.current) clearTimeout(popTimer.current);
    popTimer.current = setTimeout(() => setPopMsg(null), 1000);
  }, []);

  const showNearMiss = useCallback(() => {
    setNearMissVis(true);
    nmOp.value = withSequence(
      withTiming(1, { duration: 90 }),
      withTiming(1, { duration: 480 }),
      withTiming(0, { duration: 240 })
    );
    setTimeout(() => setNearMissVis(false), 850);
  }, []);

  // ── World → screen ────────────────────────────────────────────────────────
  const w2s = (wy: number) => wy - camY.current;

  // ── Particles ─────────────────────────────────────────────────────────────
  const spawnBurst = useCallback((
    wx: number, wy: number, n: number,
    cols: string[], spd: number, type: "dot" | "spark" | "ring" = "dot"
  ) => {
    const batch: Particle[] = Array.from({ length: n }, (_, i) => {
      const ang = (Math.PI * 2 * i) / n + Math.random() * 0.7;
      const s = (Math.random() * 3.5 + 1.5) * spd;
      return {
        id: pIdR.current++,
        wx, wy,
        vx: Math.cos(ang) * s,
        vy: Math.sin(ang) * s - (type === "spark" ? 4 : 1.5),
        life: 1, maxLife: 1,
        color: cols[Math.floor(Math.random() * cols.length)],
        size: type === "spark" ? Math.random() * 3 + 1 : Math.random() * 6 + 2.5,
        type,
      };
    });
    particlesR.current = [...particlesR.current, ...batch];
  }, []);

  // ── Score handler ─────────────────────────────────────────────────────────
  const handleScore = useCallback((isPerfect: boolean) => {
    const sh = shRef.current; const sw = swRef.current;
    const prevCombo = comboR.current;
    const mult = comboMult(prevCombo);
    const pts = (isPerfect ? 3 : 1) * mult;
    scoreR.current += pts;
    comboR.current += 1;
    heightR.current += 1;
    const newCombo = comboR.current;
    fireR.current = newCombo >= 6;

    runOnJS(setScore)(scoreR.current);
    runOnJS(setCombo)(newCombo);
    runOnJS(setHeight)(heightR.current * 12);
    runOnJS(doShake)(isPerfect);
    runOnJS(doScorePop)();
    if (newCombo >= 3) runOnJS(doComboPop)();

    // Particles
    const cols = isPerfect
      ? [Colors.perfectParticle, "#FFE066", "#FFF", Colors.hoop]
      : ["#FF7722", "#FFAA44", "#FFF9", Colors.ball];
    spawnBurst(hoopX.current, hoopWY.current, isPerfect ? 28 : 16, cols, isPerfect ? 1.8 : 1.2, "dot");
    if (isPerfect) spawnBurst(hoopX.current, hoopWY.current, 14, ["#FFE066", "#FFFF99"], 2.2, "spark");

    // CHAIN FLOW: snap ball to hoop, then ready for next shot
    bwx.current = hoopX.current;
    bwy.current = hoopWY.current;
    bvx.current = 0; bvy.current = 0;
    trailR.current = [];
    phaseRef.current = "scored";
    runOnJS(setPhase)("scored");

    // Advance camera to frame next hoop
    const nextHoopWY = hoopWY.current - sh * HOOP_SPACING_FRAC;
    camTarget.current = nextHoopWY - sh * HOOP_SCREEN_FRAC;

    // Spawn next hoop
    hoopId.current += 1;
    const nx = nextHoopX(hoopX.current, hoopId.current, sw);
    hoopX.current = nx;
    hoopWY.current = nextHoopWY;

    const lbl = isPerfect ? `PERFECT! +${pts}` : comboLabel(newCombo) ? `${comboLabel(newCombo)} +${pts}` : `+${pts}`;
    runOnJS(showPopup)(lbl);

    // After brief pause, ball returns to idle at that world pos (hoop center)
    setTimeout(() => {
      if (phaseRef.current !== "scored") return;
      phaseRef.current = "idle";
      runOnJS(setPhase)("idle");
    }, 320);

    try {
      isPerfect
        ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
        : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {}
  }, [spawnBurst, doShake, doScorePop, doComboPop, showPopup]);

  // ── Miss handler ──────────────────────────────────────────────────────────
  const handleMiss = useCallback(() => {
    const sh = shRef.current;
    livesR.current -= 1;
    comboR.current = 0; fireR.current = false;
    runOnJS(setLives)(livesR.current);
    runOnJS(setCombo)(0);
    runOnJS(doShake)(false);

    try { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error); } catch {}

    if (livesR.current <= 0) {
      phaseRef.current = "gameover";
      runOnJS(setPhase)("gameover");
      if (loopRef.current) { clearInterval(loopRef.current); loopRef.current = null; }
      return;
    }

    // Snap camera so hoop is at target, reset ball below it
    const snap = hoopWY.current - sh * HOOP_SCREEN_FRAC;
    camY.current = snap; camTarget.current = snap;
    bwx.current = hoopX.current;
    bwy.current = hoopWY.current + sh * 0.28;
    bvx.current = 0; bvy.current = 0;
    trailR.current = [];
    phaseRef.current = "idle";
    runOnJS(setPhase)("idle");
  }, [doShake]);

  // ── Near-miss ─────────────────────────────────────────────────────────────
  const checkNearMiss = useCallback(() => {
    if (nearMissLock.current) return;
    const bsy = w2s(bwy.current); const hsy = w2s(hoopWY.current);
    const edge = Math.abs(bwx.current - hoopX.current) - HOOP_W / 2;
    if (Math.abs(bsy - hsy) < 32 && edge > 0 && edge < 24) {
      nearMissLock.current = true;
      spawnBurst(bwx.current, bwy.current, 6, [Colors.ball, "#FFF8"], 0.55);
      runOnJS(showNearMiss)();
      runOnJS(doShake)(false);
      setTimeout(() => { nearMissLock.current = false; }, 1200);
    }
  }, [spawnBurst, showNearMiss, doShake]);

  // ── Collision ─────────────────────────────────────────────────────────────
  const checkCollision = useCallback(() => {
    const bsy = w2s(bwy.current); const hsy = w2s(hoopWY.current);
    const lRim = hoopX.current - HOOP_W / 2, rRim = hoopX.current + HOOP_W / 2;

    if (bvy.current > 0 && bsy > hsy - 22 && bsy < hsy + 22) {
      if (bwx.current > lRim + BALL_R && bwx.current < rRim - BALL_R) {
        handleScore(Math.abs(bwx.current - hoopX.current) < 14);
        return;
      }
      if ((Math.abs(bwx.current - lRim) < BALL_R + 5 || Math.abs(bwx.current - rRim) < BALL_R + 5)
          && Math.abs(bsy - hsy) < 14) {
        bvy.current *= -0.4; bvx.current *= 0.5;
      }
    }
    checkNearMiss();
  }, [handleScore, checkNearMiss]);

  // ── Game loop ─────────────────────────────────────────────────────────────
  const gameLoop = useCallback(() => {
    const ph = phaseRef.current;
    const sw = swRef.current; const sh = shRef.current;
    if (sw <= 0 || sh <= 0) return;
    tickRef.current += 1;

    // Always animate particles and camera (even during scored phase)
    camY.current += (camTarget.current - camY.current) * CAM_LERP;

    particlesR.current = particlesR.current
      .map(p => ({
        ...p, wx: p.wx + p.vx, wy: p.wy + p.vy,
        vy: p.vy + (p.type === "spark" ? 0.18 : 0.12),
        vx: p.vx * 0.96,
        life: p.life - (p.type === "spark" ? 0.028 : 0.018),
      }))
      .filter(p => p.life > 0);

    if (ph === "shooting") {
      bvy.current += GRAVITY;
      bwx.current += bvx.current;
      bwy.current += bvy.current;

      // Wall bounce
      if (bwx.current - BALL_R < 0) { bwx.current = BALL_R; bvx.current = Math.abs(bvx.current) * 0.65; }
      if (bwx.current + BALL_R > sw) { bwx.current = sw - BALL_R; bvx.current = -Math.abs(bvx.current) * 0.65; }

      // Camera follows ball upward
      const bsy = bwy.current - camY.current;
      if (bsy < sh * 0.52) {
        const desired = bwy.current - sh * 0.52;
        if (desired < camTarget.current) camTarget.current = desired;
      }

      // Trail
      trailR.current = [
        { wx: bwx.current, wy: bwy.current, age: 0 },
        ...trailR.current.slice(0, TRAIL_LEN - 1).map(p => ({ ...p, age: p.age + 1 })),
      ];

      checkCollision();

      if (bwy.current - camY.current > sh + 150) { handleMiss(); return; }
    } else if (ph === "scored") {
      // Ball slowly drifts toward center of screen during scored pause
      trailR.current = [];
    }

    forceRedraw();
  }, [checkCollision, handleMiss, forceRedraw]);

  // ── Start ─────────────────────────────────────────────────────────────────
  const startGame = useCallback(() => {
    const sw = swRef.current; const sh = shRef.current;
    if (sw <= 0 || sh <= 0) return;
    if (loopRef.current) { clearInterval(loopRef.current); loopRef.current = null; }

    const firstHoopWY = sh * 0.38;
    hoopX.current = sw * 0.5;
    hoopWY.current = firstHoopWY;
    hoopId.current = 0;
    camY.current = 0; camTarget.current = 0;
    bwx.current = sw * 0.5;
    bwy.current = firstHoopWY + sh * 0.30;
    bvx.current = 0; bvy.current = 0;
    scoreR.current = 0; comboR.current = 0;
    livesR.current = MAX_LIVES; heightR.current = 0;
    fireR.current = false; nearMissLock.current = false;
    particlesR.current = []; trailR.current = [];
    tickRef.current = 0;

    setScore(0); setCombo(0); setLives(MAX_LIVES); setHeight(0);
    phaseRef.current = "idle"; setPhase("idle");
    loopRef.current = setInterval(gameLoop, TICK_MS);
    forceRedraw();
  }, [gameLoop, forceRedraw]);

  const startedRef = useRef(false);
  useEffect(() => {
    if (sizeKnown && !startedRef.current) {
      startedRef.current = true;
      startGame();
    }
    return () => { if (loopRef.current) clearInterval(loopRef.current); };
  }, [sizeKnown]);

  // ── Pan responder ─────────────────────────────────────────────────────────
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,

    onPanResponderGrant: (e) => {
      if (phaseRef.current !== "idle") return;
      const pt = { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY };
      aimStart.current = pt; aimCur.current = pt;
      phaseRef.current = "aiming"; setPhase("aiming");
    },

    onPanResponderMove: (e) => {
      if (phaseRef.current !== "aiming") return;
      aimCur.current = { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY };
      redraw(n => n + 1);
    },

    onPanResponderRelease: (e) => {
      if (phaseRef.current !== "aiming") return;
      const dx = aimStart.current.x - e.nativeEvent.locationX;
      const dy = aimStart.current.y - e.nativeEvent.locationY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 10) { phaseRef.current = "idle"; setPhase("idle"); return; }

      // Smooth power curve: logarithmic scaling for feel
      const rawPow = Math.min(dist / 8, 18);
      const power = rawPow * (fireR.current ? 1.07 : 1);
      const ang = Math.atan2(dy, dx);
      bvx.current = Math.cos(ang) * power;
      bvy.current = Math.sin(ang) * power;
      trailR.current = [];
      phaseRef.current = "shooting"; setPhase("shooting");
      try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); } catch {}
    },

    onPanResponderTerminate: () => {
      if (phaseRef.current === "aiming") { phaseRef.current = "idle"; setPhase("idle"); }
    },
  })).current;

  // ── Derived render values ─────────────────────────────────────────────────
  const ballSX = bwx.current;
  const ballSY = sizeKnown ? w2s(bwy.current) : 0;
  const hoopSX = hoopX.current;
  const hoopSY = sizeKnown ? w2s(hoopWY.current) : 0;
  const hw = HOOP_W / 2;
  const isFire = fireR.current;
  const cCombo = combo;
  const glow = glowLevel(cCombo);
  const bc = ballColors(cCombo, isFire);
  const tick = tickRef.current;

  // Rim pulse (subtle breathing animation)
  const rimPulse = 0.7 + Math.sin(tick * 0.08) * 0.3;
  const hoopGlowR = 14 + Math.sin(tick * 0.12) * 4;

  // Aim trajectory
  const aimDots: { x: number; y: number; op: number }[] = [];
  if (phase === "aiming" && sizeKnown) {
    const dx = aimStart.current.x - aimCur.current.x;
    const dy = aimStart.current.y - aimCur.current.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist >= 10) {
      const power = Math.min(dist / 8, 18);
      const ang = Math.atan2(dy, dx);
      let px = bwx.current, py = bwy.current;
      let pvx = Math.cos(ang) * power, pvy = Math.sin(ang) * power;
      for (let i = 0; i < 26; i++) {
        pvy += GRAVITY; px += pvx; py += pvy;
        if (i % 2 === 0) {
          const op = (1 - i / 26) * 0.72;
          aimDots.push({ x: px, y: w2s(py), op });
        }
      }
    }
  }

  // Visible stars (parallax)
  const visStars = sizeKnown ? starsRef.current.filter(s => {
    const sy = s.wy - camY.current * s.speed;
    return sy > -10 && sy < SH + 10;
  }) : [];

  return (
    <View style={ss.root}>
      <StatusBar hidden />

      {sizeKnown && (
        <Animated.View style={[ss.fill, containerStyle]}>

          {/* SVG Canvas */}
          <View style={ss.fill} {...pan.panHandlers}>
            <Svg width={SW} height={SH}>
              <Defs>
                {/* Dynamic sky gradient */}
                <LinearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor={isFire ? "#1A0A00" : "#080E1C"} />
                  <Stop offset="60%" stopColor={isFire ? "#0D0500" : "#050A14"} />
                  <Stop offset="100%" stopColor="#020408" />
                </LinearGradient>

                {/* Ball gradient */}
                <RadialGradient id="ballG" cx="36%" cy="28%" r="70%">
                  <Stop offset="0%" stopColor={bc.top} />
                  <Stop offset="50%" stopColor={bc.mid} />
                  <Stop offset="100%" stopColor={bc.bot} />
                </RadialGradient>

                {/* Ball glow */}
                <RadialGradient id="ballGlow" cx="50%" cy="50%" r="50%">
                  <Stop offset="0%" stopColor={isFire ? "#FF6600" : "#FF8833"} stopOpacity={0.55 + glow * 0.35} />
                  <Stop offset="100%" stopColor={isFire ? "#FF2200" : "#FF4400"} stopOpacity={0} />
                </RadialGradient>

                {/* Hoop glow */}
                <RadialGradient id="hoopGlow" cx="50%" cy="50%" r="50%">
                  <Stop offset="0%" stopColor="#FF7700" stopOpacity={0.28 * rimPulse} />
                  <Stop offset="100%" stopColor="#FF4400" stopOpacity={0} />
                </RadialGradient>

                {/* Perfect flash */}
                <RadialGradient id="perfectFlash" cx="50%" cy="50%" r="50%">
                  <Stop offset="0%" stopColor="#FFEE88" stopOpacity={0.6} />
                  <Stop offset="100%" stopColor="#FFAA33" stopOpacity={0} />
                </RadialGradient>
              </Defs>

              {/* Background */}
              <Rect x={0} y={0} width={SW} height={SH} fill="url(#bg)" />

              {/* Parallax stars - two layers at different speeds */}
              {visStars.map((s, i) => (
                <Circle
                  key={i}
                  cx={s.x}
                  cy={s.wy - camY.current * s.speed}
                  r={s.r} fill="#FFF" opacity={s.a * (0.7 + Math.sin(tick * 0.04 + i) * 0.3)}
                />
              ))}

              {/* Distant floor / ground line far below ball (depth cue) */}

              {/* Ball trail */}
              {trailR.current.map((pt, i) => {
                const frac = 1 - pt.age / TRAIL_LEN;
                const trailColor = isFire
                  ? (pt.age % 2 === 0 ? "#FF6600" : "#FFCC00")
                  : (glow > 0.4 ? "#FF7733" : "#CC5522");
                const r = Math.max(BALL_R * frac * (0.55 + glow * 0.25), 1);
                return (
                  <Circle
                    key={i} cx={pt.wx} cy={w2s(pt.wy)} r={r}
                    fill={trailColor}
                    opacity={frac * (0.18 + glow * 0.35 + (isFire ? 0.25 : 0))}
                  />
                );
              })}

              {/* ── HOOP ── */}
              <G>
                {/* Hoop glow halo */}
                <Ellipse
                  cx={hoopSX} cy={hoopSY}
                  rx={hw + hoopGlowR + glow * 12} ry={(hw + hoopGlowR) * 0.25}
                  fill="url(#hoopGlow)"
                />
                {/* Under-rim glow bar */}
                <Rect
                  x={hoopSX - hw - 4} y={hoopSY - 2}
                  width={HOOP_W + 8} height={10}
                  fill="#FF6600" opacity={0.08 + rimPulse * 0.07}
                  rx={5}
                />

                {/* Backboard pole */}
                <Rect x={hoopSX + hw - 5} y={hoopSY - 62} width={10} height={66}
                  fill="#C8CAD0" rx={5}
                />
                {/* Backboard face */}
                <Rect x={hoopSX + hw + 5} y={hoopSY - 52} width={22} height={48}
                  fill="#E8EAF0" rx={3}
                />
                {/* Backboard neon border */}
                <Rect x={hoopSX + hw + 7} y={hoopSY - 38} width={18} height={32}
                  fill="none" stroke="#CC2222" strokeWidth={2.5} rx={2}
                />
                {/* Backboard center */}
                <Rect x={hoopSX + hw + 12} y={hoopSY - 32} width={8} height={8}
                  fill="none" stroke="#CC2222" strokeWidth={1.5} rx={1}
                />

                {/* Net lines - 6 strands */}
                {[0, 1, 2, 3, 4, 5].map(i => {
                  const nx = hoopSX - hw + (HOOP_W / 5) * i;
                  const tx = hoopSX + (nx - hoopSX) * 0.45;
                  const tx2 = hoopSX + (nx - hoopSX) * 0.2;
                  return (
                    <G key={i}>
                      <Line x1={nx} y1={hoopSY + 6} x2={tx} y2={hoopSY + 20}
                        stroke="rgba(255,255,255,0.55)" strokeWidth={1.5} />
                      <Line x1={tx} y1={hoopSY + 20} x2={tx2} y2={hoopSY + 36}
                        stroke="rgba(255,255,255,0.38)" strokeWidth={1.2} />
                    </G>
                  );
                })}
                {/* Net bottom curve */}
                <Path
                  d={`M ${hoopSX - hw * 0.45} ${hoopSY + 36} Q ${hoopSX} ${hoopSY + 46} ${hoopSX + hw * 0.45} ${hoopSY + 36}`}
                  fill="none" stroke="rgba(255,255,255,0.38)" strokeWidth={1.4}
                />
                {/* Net mid cross lines */}
                <Line x1={hoopSX - hw * 0.5} y1={hoopSY + 20} x2={hoopSX + hw * 0.5} y2={hoopSY + 20}
                  stroke="rgba(255,255,255,0.22)" strokeWidth={1} />

                {/* Rim left dot / cap */}
                <Circle cx={hoopSX - hw} cy={hoopSY} r={6.5} fill="#E05500" />
                <Circle cx={hoopSX - hw} cy={hoopSY} r={4} fill="#FF8833" />
                {/* Rim right dot / cap */}
                <Circle cx={hoopSX + hw} cy={hoopSY} r={6.5} fill="#E05500" />
                <Circle cx={hoopSX + hw} cy={hoopSY} r={4} fill="#FF8833" />
                {/* Rim bar */}
                <Line x1={hoopSX - hw + 6} y1={hoopSY} x2={hoopSX + hw - 6} y2={hoopSY}
                  stroke="#E05500" strokeWidth={RIM_H} strokeLinecap="round"
                />
                {/* Rim highlight */}
                <Line x1={hoopSX - hw + 6} y1={hoopSY - 2} x2={hoopSX + hw - 6} y2={hoopSY - 2}
                  stroke="#FF9944" strokeWidth={2} strokeLinecap="round" opacity={0.7}
                />
                {/* Rim neon glow */}
                <Line x1={hoopSX - hw + 6} y1={hoopSY} x2={hoopSX + hw - 6} y2={hoopSY}
                  stroke="#FF6600" strokeWidth={RIM_H + 6} strokeLinecap="round"
                  opacity={0.1 + rimPulse * 0.12}
                />
              </G>

              {/* Particles */}
              {particlesR.current.map(p => {
                const s = p.type === "spark" ? Math.max(p.size * p.life * 0.8, 0.4) : Math.max(p.size * p.life, 0.5);
                return (
                  <Circle key={p.id} cx={p.wx} cy={w2s(p.wy)} r={s}
                    fill={p.color} opacity={p.life * 0.9}
                  />
                );
              })}

              {/* ── BALL ── */}
              <G>
                {/* Ground shadow (when near hoop) */}
                <Ellipse
                  cx={ballSX} cy={ballSY + BALL_R + 3}
                  rx={BALL_R * 0.75} ry={BALL_R * 0.18}
                  fill="rgba(0,0,0,0.25)"
                />
                {/* Glow aura (grows with combo) */}
                <Circle cx={ballSX} cy={ballSY}
                  r={BALL_R + 8 + glow * 18 + (isFire ? 10 : 0)}
                  fill="url(#ballGlow)"
                />
                {/* Fire ring at high combo */}
                {isFire && (
                  <Circle cx={ballSX} cy={ballSY}
                    r={BALL_R + 4 + Math.sin(tick * 0.15) * 3}
                    fill="rgba(255,80,0,0.18)"
                  />
                )}
                {/* Ball body */}
                <Circle cx={ballSX} cy={ballSY} r={BALL_R} fill="url(#ballG)" />
                {/* Seam horizontal */}
                <Path
                  d={`M ${ballSX - BALL_R} ${ballSY} Q ${ballSX} ${ballSY - BALL_R * 0.4} ${ballSX + BALL_R} ${ballSY}`}
                  fill="none" stroke="rgba(0,0,0,0.38)" strokeWidth={2.2}
                />
                {/* Seam vertical */}
                <Path
                  d={`M ${ballSX} ${ballSY - BALL_R} Q ${ballSX + BALL_R * 0.4} ${ballSY} ${ballSX} ${ballSY + BALL_R}`}
                  fill="none" stroke="rgba(0,0,0,0.38)" strokeWidth={2.2}
                />
                {/* Specular highlight */}
                <Ellipse
                  cx={ballSX - BALL_R * 0.22} cy={ballSY - BALL_R * 0.28}
                  rx={BALL_R * 0.22} ry={BALL_R * 0.13}
                  fill="rgba(255,255,255,0.45)"
                />
              </G>

              {/* Aim trajectory dots */}
              {aimDots.map((pt, i) => (
                <Circle
                  key={i} cx={pt.x} cy={pt.y}
                  r={Math.max(4 - i * 0.14, 1)}
                  fill="#FFF" opacity={pt.op}
                />
              ))}

              {/* Direction arrow on ball when idle */}
              {phase === "idle" && (
                <Circle cx={ballSX} cy={ballSY - BALL_R - 12} r={5}
                  fill="#FFF" opacity={0.5 + Math.sin(tick * 0.1) * 0.3}
                />
              )}
            </Svg>
          </View>

          {/* ── HUD ── */}
          <View style={[ss.hud, { paddingTop: topPad + 8, pointerEvents: "none" } as any]}>
            <View style={ss.hudRow}>
              <Animated.View style={[ss.hudBox, scoreStyle]}>
                <Text style={ss.hudBig}>{score}</Text>
                <Text style={ss.hudLbl}>SCORE</Text>
              </Animated.View>

              <View style={ss.hearts}>
                {Array.from({ length: MAX_LIVES }).map((_, i) => (
                  <View key={i} style={[ss.heart, {
                    opacity: i < lives ? 1 : 0.15,
                    backgroundColor: i < lives ? Colors.lives : "#555",
                  }]} />
                ))}
              </View>

              <View style={ss.hudBox}>
                <Text style={ss.hudMid}>{height}m</Text>
                <Text style={ss.hudLbl}>HEIGHT</Text>
              </View>
            </View>

            {/* Combo badge */}
            {cCombo >= 3 && (
              <Animated.View style={[ss.comboBadge, comboStyle, isFire && ss.fireBadge]}>
                <Text style={[ss.comboTxt, isFire && ss.fireTxt]}>
                  {isFire ? `FIRE  ×${comboMult(cCombo)}` : `×${comboMult(cCombo)}  ${comboLabel(cCombo)}`}
                </Text>
              </Animated.View>
            )}
          </View>

          {/* Score popup */}
          {popMsg != null && (
            <Animated.View style={[ss.popup, popStyle, { pointerEvents: "none" } as any]}>
              <Text style={[ss.popTxt, isFire && ss.firePopTxt]}>{popMsg}</Text>
            </Animated.View>
          )}

          {/* Near miss */}
          {nearMissVis && (
            <Animated.View style={[ss.nearMiss, nmStyle, { pointerEvents: "none" } as any]}>
              <Text style={ss.nearTxt}>SO CLOSE!</Text>
            </Animated.View>
          )}

          {/* Idle hint */}
          {(phase === "idle" || phase === "aiming") && score === 0 && (
            <View style={[ss.hint, { paddingBottom: botPad + 28, pointerEvents: "none" } as any]}>
              <View style={ss.hintBox}>
                <Text style={ss.hintTitle}>BASKETBALL</Text>
                <Text style={ss.hintSub}>Drag up and release to shoot</Text>
                <Text style={ss.hintTip}>Score chains to build combos</Text>
              </View>
            </View>
          )}
        </Animated.View>
      )}

      {/* ── Game Over ── */}
      {phase === "gameover" && (
        <View style={[ss.overOverlay, { paddingTop: topPad, paddingBottom: botPad }]}>
          <View style={ss.overCard}>
            <Text style={ss.overTitle}>GAME OVER</Text>
            <View style={ss.overStats}>
              <View style={ss.overStat}>
                <Text style={ss.overVal}>{score}</Text>
                <Text style={ss.overLbl}>SCORE</Text>
              </View>
              <View style={ss.overDiv} />
              <View style={ss.overStat}>
                <Text style={ss.overVal}>{height}m</Text>
                <Text style={ss.overLbl}>HEIGHT</Text>
              </View>
            </View>
            <TouchableOpacity style={ss.btn} onPress={startGame} activeOpacity={0.82}>
              <Text style={ss.btnTxt}>PLAY AGAIN</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const ss = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#030608" },
  fill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },

  hud: { position: "absolute", top: 0, left: 0, right: 0, paddingHorizontal: 14 },
  hudRow: {
    flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    backgroundColor: "rgba(8,12,22,0.92)",
    borderRadius: 20, paddingHorizontal: 20, paddingVertical: 11,
    borderWidth: 1, borderColor: "rgba(255,120,40,0.12)",
  },
  hudBox: { alignItems: "center", minWidth: 68 },
  hudBig: { fontSize: 36, fontWeight: "800", color: "#FFF" },
  hudMid: { fontSize: 22, fontWeight: "700", color: "rgba(255,200,120,0.7)" },
  hudLbl: { fontSize: 8, fontWeight: "600", color: "rgba(255,255,255,0.32)", letterSpacing: 2.8, marginTop: 2 },
  hearts: { flexDirection: "row", gap: 6, alignItems: "center" },
  heart: { width: 14, height: 12, borderRadius: 2 },

  comboBadge: {
    alignSelf: "center", marginTop: 8,
    backgroundColor: "rgba(200,70,10,0.13)",
    borderWidth: 1, borderColor: "rgba(220,100,30,0.38)",
    borderRadius: 22, paddingHorizontal: 20, paddingVertical: 6,
  },
  fireBadge: {
    backgroundColor: "rgba(255,120,0,0.18)",
    borderColor: "rgba(255,160,30,0.6)",
  },
  comboTxt: { fontSize: 14, fontWeight: "800", color: "#FF9944", letterSpacing: 1.2 },
  fireTxt: { color: "#FFD040" },

  popup: { position: "absolute", top: "34%", left: 0, right: 0, alignItems: "center" },
  popTxt: { fontSize: 32, fontWeight: "800", color: Colors.perfect, letterSpacing: 2.5 },
  firePopTxt: { color: "#FFD040" },
  nearMiss: { position: "absolute", top: "44%", left: 0, right: 0, alignItems: "center" },
  nearTxt: { fontSize: 22, fontWeight: "800", color: "#FF4444", letterSpacing: 2 },

  hint: { position: "absolute", bottom: 0, left: 0, right: 0, alignItems: "center" },
  hintBox: {
    backgroundColor: "rgba(8,12,22,0.94)", borderRadius: 24,
    paddingHorizontal: 38, paddingVertical: 22, alignItems: "center",
    borderWidth: 1, borderColor: "rgba(255,120,40,0.12)",
  },
  hintTitle: { fontSize: 22, fontWeight: "800", color: "#FFF", letterSpacing: 5, marginBottom: 8 },
  hintSub: { fontSize: 15, color: Colors.ball, marginBottom: 5, fontWeight: "600" },
  hintTip: { fontSize: 12, color: "rgba(255,255,255,0.38)" },

  overOverlay: {
    position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: "rgba(2,5,12,0.96)",
    justifyContent: "center", alignItems: "center", paddingHorizontal: 24,
  },
  overCard: {
    backgroundColor: "#0A1020", borderRadius: 30, padding: 38,
    width: "100%", maxWidth: 340, alignItems: "center",
    borderWidth: 1, borderColor: "rgba(255,100,30,0.15)",
  },
  overTitle: { fontSize: 32, fontWeight: "800", color: Colors.gameOver, letterSpacing: 5, marginBottom: 28 },
  overStats: { flexDirection: "row", alignItems: "center", gap: 28, marginBottom: 32 },
  overStat: { alignItems: "center" },
  overVal: { fontSize: 42, fontWeight: "800", color: "#FFF" },
  overLbl: { fontSize: 10, fontWeight: "600", color: "rgba(255,255,255,0.36)", letterSpacing: 2.5, marginTop: 5 },
  overDiv: { width: 1, height: 50, backgroundColor: "rgba(255,255,255,0.07)" },
  btn: {
    backgroundColor: Colors.button, borderRadius: 16,
    paddingVertical: 16, width: "100%", alignItems: "center",
  },
  btnTxt: { fontSize: 17, fontWeight: "800", color: "#FFF", letterSpacing: 3.5 },
});
