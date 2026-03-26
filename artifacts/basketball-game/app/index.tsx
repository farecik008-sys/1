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
  Circle,
  Rect,
  Line,
  Path,
  Ellipse,
  Defs,
  RadialGradient,
  Stop,
  LinearGradient,
  G,
} from "react-native-svg";
import * as Haptics from "expo-haptics";
import Colors from "@/constants/colors";

// ─── Physics / game constants ─────────────────────────────────────────────────
const BALL_R = 18;
const HOOP_W = 72;
const HOOP_RIM_THICK = 7;
const GRAVITY = 0.44;
const TICK_MS = 16;
const MAX_LIVES = 5;
const TRAIL_LEN = 15;
const CAM_LERP = 0.07;

// ─── Types ────────────────────────────────────────────────────────────────────
type Phase = "idle" | "aiming" | "shooting" | "gameover";

interface Particle {
  id: number; wx: number; wy: number;
  vx: number; vy: number; life: number;
  color: string; size: number;
}

interface TrailPt { wx: number; wy: number; age: number; }

// ─── Helpers ──────────────────────────────────────────────────────────────────
function comboMultiplier(c: number): number {
  if (c >= 8) return 5; if (c >= 5) return 3; if (c >= 3) return 2; return 1;
}
function comboLabel(c: number): string {
  if (c >= 8) return `UNSTOPPABLE! ×5`;
  if (c >= 5) return `ON FIRE! ×3`;
  if (c >= 3) return `COMBO ×2`;
  return "";
}
function nextHoopX(prevX: number, idx: number, sw: number): number {
  const margin = 72;
  const usable = sw - margin * 2;
  const seg = idx % 3;
  if (seg === 0) return margin + Math.random() * usable * 0.36;
  if (seg === 1) return sw - margin - Math.random() * usable * 0.36;
  return margin + usable * 0.28 + Math.random() * usable * 0.44;
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function GameScreen() {
  const insets = useSafeAreaInsets();
  const topPad = Platform.OS === "web" ? 0 : insets.top;
  const botPad = Platform.OS === "web" ? 0 : insets.bottom;

  // Use the hook so we always get correct screen dimensions
  const dims = useWindowDimensions();
  const SW = dims.width;
  const SH = dims.height;
  const sizeKnown = SW > 0 && SH > 0;

  // Store dims in refs so callbacks always see latest values (avoids stale closure)
  const swRef = useRef(SW);
  const shRef = useRef(SH);
  useEffect(() => { swRef.current = SW; shRef.current = SH; }, [SW, SH]);

  // ── UI state ────────────────────────────────────────────────────────────
  const [phase, setPhase] = useState<Phase>("idle");
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(0);
  const [lives, setLives] = useState(MAX_LIVES);
  const [height, setHeight] = useState(0);
  const [popMsg, setPopMsg] = useState<string | null>(null);
  const [nearMissVis, setNearMissVis] = useState(false);
  const [, redraw] = useState(0);
  const forceRedraw = useCallback(() => redraw(n => n + 1), []);

  // ── Game refs (mutable) ─────────────────────────────────────────────────
  const phaseRef = useRef<Phase>("idle");

  // Ball in world space
  const bwx = useRef(0);
  const bwy = useRef(0);
  const bvx = useRef(0);
  const bvy = useRef(0);

  // Camera
  const camY = useRef(0);      // world Y at screen top
  const camTarget = useRef(0);

  // Hoop
  const hoopX = useRef(0);
  const hoopWY = useRef(0);
  const hoopId = useRef(0);

  // Counters
  const scoreR = useRef(0);
  const comboR = useRef(0);
  const livesR = useRef(MAX_LIVES);
  const heightR = useRef(0);

  // Effects
  const particlesR = useRef<Particle[]>([]);
  const trailR = useRef<TrailPt[]>([]);
  const pIdR = useRef(0);
  const fireBall = useRef(false);
  const nearMissLock = useRef(false);

  // Aiming
  const aimStart = useRef({ x: 0, y: 0 });
  const aimCur = useRef({ x: 0, y: 0 });

  // Loop
  const loopRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const popTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Stars (generated once per size) ─────────────────────────────────────
  const starsRef = useRef<{ x: number; wy: number; r: number; a: number }[]>([]);
  useEffect(() => {
    if (!sizeKnown) return;
    starsRef.current = Array.from({ length: 100 }, () => ({
      x: Math.random() * swRef.current,
      wy: Math.random() * shRef.current * 8,
      r: Math.random() * 1.8 + 0.3,
      a: Math.random() * 0.5 + 0.15,
    }));
  }, [sizeKnown]);

  // ── Reanimated ──────────────────────────────────────────────────────────
  const shX = useSharedValue(0);
  const shY = useSharedValue(0);
  const scScale = useSharedValue(1);
  const popOpacity = useSharedValue(0);
  const nmOpacity = useSharedValue(0);

  const containerStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: shX.value }, { translateY: shY.value }],
  }));
  const scoreStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scScale.value }],
  }));
  const popStyle = useAnimatedStyle(() => ({ opacity: popOpacity.value }));
  const nmStyle = useAnimatedStyle(() => ({ opacity: nmOpacity.value }));

  const doShake = useCallback(() => {
    const m = 7;
    shX.value = withSequence(
      withTiming(m, { duration: 38 }), withTiming(-m, { duration: 38 }),
      withTiming(m * 0.5, { duration: 38 }), withTiming(0, { duration: 38 })
    );
  }, []);

  const doScorePop = useCallback(() => {
    scScale.value = withSequence(
      withSpring(1.55, { damping: 3, stiffness: 380 }),
      withSpring(1, { damping: 10 })
    );
  }, []);

  const showPopup = useCallback((msg: string) => {
    setPopMsg(msg);
    popOpacity.value = withSequence(
      withTiming(1, { duration: 150 }),
      withTiming(1, { duration: 640 }),
      withTiming(0, { duration: 280 })
    );
    if (popTimer.current) clearTimeout(popTimer.current);
    popTimer.current = setTimeout(() => setPopMsg(null), 1100);
  }, []);

  const showNearMiss = useCallback(() => {
    setNearMissVis(true);
    nmOpacity.value = withSequence(
      withTiming(1, { duration: 100 }),
      withTiming(1, { duration: 500 }),
      withTiming(0, { duration: 260 })
    );
    setTimeout(() => setNearMissVis(false), 900);
  }, []);

  // World ↔ screen
  const w2s = (wy: number) => wy - camY.current;

  // ── Particles ────────────────────────────────────────────────────────────
  const spawnParticles = useCallback((
    wx: number, wy: number, n: number, cols: string[], spd: number
  ) => {
    const batch: Particle[] = Array.from({ length: n }, (_, i) => {
      const ang = (Math.PI * 2 * i) / n + Math.random() * 0.9;
      const s = (Math.random() * 3 + 1.5) * spd;
      return {
        id: pIdR.current++,
        wx, wy, vx: Math.cos(ang) * s, vy: Math.sin(ang) * s - 2,
        life: 1, color: cols[Math.floor(Math.random() * cols.length)],
        size: Math.random() * 5 + 2,
      };
    });
    particlesR.current = [...particlesR.current, ...batch];
  }, []);

  // ── Score ────────────────────────────────────────────────────────────────
  const handleScore = useCallback((isPerfect: boolean) => {
    const mult = comboMultiplier(comboR.current);
    const pts = (isPerfect ? 3 : 1) * mult;
    scoreR.current += pts;
    comboR.current += 1;
    heightR.current += 1;
    fireBall.current = comboR.current >= 5;

    runOnJS(setScore)(scoreR.current);
    runOnJS(setCombo)(comboR.current);
    runOnJS(setHeight)(heightR.current * 12);
    runOnJS(doShake)();
    runOnJS(doScorePop)();

    spawnParticles(
      hoopX.current, hoopWY.current,
      isPerfect ? 22 : 14,
      isPerfect
        ? [Colors.perfectParticle, "#FFF", Colors.hoop]
        : [Colors.particle, Colors.ball, "#FFF8"],
      isPerfect ? 1.6 : 1.1
    );

    // Advance camera: scored hoop sits at 40% from top
    camTarget.current = hoopWY.current - shRef.current * 0.40;

    // Next hoop ABOVE current
    const newHoopWY = hoopWY.current - shRef.current * 0.30;
    hoopId.current += 1;
    hoopX.current = nextHoopX(hoopX.current, hoopId.current, swRef.current);
    hoopWY.current = newHoopWY;

    const lbl = isPerfect ? `PERFECT! +${pts}` : comboLabel(comboR.current);
    if (lbl) runOnJS(showPopup)(lbl);

    try {
      isPerfect
        ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
        : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {}
  }, [spawnParticles, doShake, doScorePop, showPopup]);

  // ── Miss ─────────────────────────────────────────────────────────────────
  const handleMiss = useCallback(() => {
    livesR.current -= 1;
    comboR.current = 0;
    fireBall.current = false;
    runOnJS(setLives)(livesR.current);
    runOnJS(setCombo)(0);
    runOnJS(doShake)();

    try { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error); } catch {}

    if (livesR.current <= 0) {
      phaseRef.current = "gameover";
      runOnJS(setPhase)("gameover");
      if (loopRef.current) { clearInterval(loopRef.current); loopRef.current = null; }
      return;
    }

    // Snap camera so hoop stays at 40% from top
    camY.current = hoopWY.current - shRef.current * 0.40;
    camTarget.current = camY.current;

    bwx.current = hoopX.current;
    bwy.current = hoopWY.current + shRef.current * 0.30;
    bvx.current = 0; bvy.current = 0;
    trailR.current = [];

    phaseRef.current = "idle";
    runOnJS(setPhase)("idle");
  }, [doShake]);

  // ── Near-miss ─────────────────────────────────────────────────────────────
  const checkNearMiss = useCallback(() => {
    if (nearMissLock.current) return;
    const bsy = w2s(bwy.current);
    const hsy = w2s(hoopWY.current);
    const edgeDist = Math.abs(bwx.current - hoopX.current) - HOOP_W / 2;
    if (Math.abs(bsy - hsy) < 35 && edgeDist > 0 && edgeDist < 26) {
      nearMissLock.current = true;
      spawnParticles(bwx.current, bwy.current, 5, [Colors.ball, "#FFF9"], 0.5);
      runOnJS(showNearMiss)();
      runOnJS(doShake)();
      setTimeout(() => { nearMissLock.current = false; }, 1400);
    }
  }, [spawnParticles, showNearMiss, doShake]);

  // ── Collision ─────────────────────────────────────────────────────────────
  const checkCollision = useCallback(() => {
    const bsy = w2s(bwy.current);
    const hsy = w2s(hoopWY.current);
    const lRim = hoopX.current - HOOP_W / 2;
    const rRim = hoopX.current + HOOP_W / 2;

    if (bvy.current > 0 && bsy > hsy - 24 && bsy < hsy + 24) {
      if (bwx.current > lRim + BALL_R && bwx.current < rRim - BALL_R) {
        handleScore(Math.abs(bwx.current - hoopX.current) < 15);
        return;
      }
      if ((Math.abs(bwx.current - lRim) < BALL_R + 4 ||
           Math.abs(bwx.current - rRim) < BALL_R + 4) &&
          Math.abs(bsy - hsy) < 12) {
        bvy.current *= -0.45; bvx.current *= 0.55;
      }
    }
    checkNearMiss();
  }, [handleScore, checkNearMiss]);

  // ── Game loop ─────────────────────────────────────────────────────────────
  const gameLoop = useCallback(() => {
    if (phaseRef.current !== "shooting") return;
    const sw = swRef.current;
    const sh = shRef.current;
    if (sw <= 0 || sh <= 0) return;

    bvy.current += GRAVITY;
    bwx.current += bvx.current;
    bwy.current += bvy.current;

    // Wall bounce
    if (bwx.current - BALL_R < 0) { bwx.current = BALL_R; bvx.current = Math.abs(bvx.current) * 0.68; }
    if (bwx.current + BALL_R > sw) { bwx.current = sw - BALL_R; bvx.current = -Math.abs(bvx.current) * 0.68; }

    // Camera follows ball up only
    const ballSY = bwy.current - camY.current;
    if (ballSY < sh * 0.55) {
      const desired = bwy.current - sh * 0.55;
      if (desired < camTarget.current) camTarget.current = desired;
    }
    camY.current += (camTarget.current - camY.current) * CAM_LERP;

    // Trail
    trailR.current = [
      { wx: bwx.current, wy: bwy.current, age: 0 },
      ...trailR.current.slice(0, TRAIL_LEN - 1).map(p => ({ ...p, age: p.age + 1 })),
    ];

    // Particles
    particlesR.current = particlesR.current
      .map(p => ({ ...p, wx: p.wx + p.vx, wy: p.wy + p.vy, vy: p.vy + 0.1, life: p.life - 0.02 }))
      .filter(p => p.life > 0);

    checkCollision();

    if (bwy.current - camY.current > sh + 130) { handleMiss(); return; }

    forceRedraw();
  }, [checkCollision, handleMiss, forceRedraw]);

  // ── Start ─────────────────────────────────────────────────────────────────
  const startGame = useCallback(() => {
    const sw = swRef.current;
    const sh = shRef.current;
    if (sw <= 0 || sh <= 0) return;
    if (loopRef.current) { clearInterval(loopRef.current); loopRef.current = null; }

    const firstHoopWY = sh * 0.40;
    hoopX.current = sw * 0.5;
    hoopWY.current = firstHoopWY;
    hoopId.current = 0;

    camY.current = 0;
    camTarget.current = 0;

    bwx.current = sw * 0.5;
    bwy.current = firstHoopWY + sh * 0.28;
    bvx.current = 0; bvy.current = 0;

    scoreR.current = 0; comboR.current = 0;
    livesR.current = MAX_LIVES; heightR.current = 0;
    fireBall.current = false; nearMissLock.current = false;
    particlesR.current = []; trailR.current = [];

    setScore(0); setCombo(0);
    setLives(MAX_LIVES); setHeight(0);
    phaseRef.current = "idle"; setPhase("idle");

    loopRef.current = setInterval(gameLoop, TICK_MS);

    // Force immediate re-render so positions are reflected
    forceRedraw();
  }, [gameLoop, forceRedraw]);

  // Auto-start once size is known
  const startedRef = useRef(false);
  useEffect(() => {
    if (sizeKnown && !startedRef.current) {
      startedRef.current = true;
      startGame();
    }
    return () => { if (loopRef.current) clearInterval(loopRef.current); };
  }, [sizeKnown]);

  // ── Pan responder ─────────────────────────────────────────────────────────
  const pan = useRef(
    PanResponder.create({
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

        if (dist < 8) { phaseRef.current = "idle"; setPhase("idle"); return; }

        const power = Math.min(dist / 7.5, 17) * (fireBall.current ? 1.08 : 1);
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
    })
  ).current;

  // ── Derived render values ────────────────────────────────────────────────
  const ballSX = bwx.current;
  const ballSY = sizeKnown ? w2s(bwy.current) : 0;
  const hoopSX = hoopX.current;
  const hoopSY = sizeKnown ? w2s(hoopWY.current) : 0;
  const hw = HOOP_W / 2;
  const isFire = fireBall.current;

  // Aim trajectory
  const aimDots: { x: number; y: number }[] = [];
  if (phase === "aiming" && sizeKnown) {
    const dx = aimStart.current.x - aimCur.current.x;
    const dy = aimStart.current.y - aimCur.current.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist >= 8) {
      const power = Math.min(dist / 7.5, 17);
      const ang = Math.atan2(dy, dx);
      let px = bwx.current, py = bwy.current;
      let pvx = Math.cos(ang) * power, pvy = Math.sin(ang) * power;
      for (let i = 0; i < 22; i++) {
        pvy += GRAVITY; px += pvx; py += pvy;
        if (i % 2 === 0) aimDots.push({ x: px, y: w2s(py) });
      }
    }
  }

  // Visible stars
  const visStars = sizeKnown ? starsRef.current.filter(s => {
    const sy = s.wy - camY.current * 0.2;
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
                <LinearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor="#0B1020" />
                  <Stop offset="100%" stopColor="#060A14" />
                </LinearGradient>
                <RadialGradient id="ballG" cx="33%" cy="28%" r="65%">
                  <Stop offset="0%" stopColor={isFire ? "#FFD050" : Colors.ballHighlight} />
                  <Stop offset="55%" stopColor={isFire ? "#FF5200" : Colors.ball} />
                  <Stop offset="100%" stopColor={isFire ? "#7A1000" : Colors.ballShadow} />
                </RadialGradient>
              </Defs>

              {/* Background */}
              <Rect x={0} y={0} width={SW} height={SH} fill="url(#bg)" />

              {/* Stars */}
              {visStars.map((s, i) => (
                <Circle key={i} cx={s.x} cy={s.wy - camY.current * 0.2} r={s.r} fill="#FFF" opacity={s.a} />
              ))}

              {/* Trail */}
              {trailR.current.map((pt, i) => {
                const frac = 1 - pt.age / TRAIL_LEN;
                return (
                  <Circle
                    key={i} cx={pt.wx} cy={w2s(pt.wy)}
                    r={Math.max(BALL_R * frac * 0.65, 1)}
                    fill={isFire ? (i % 2 === 0 ? "#FF6200" : "#FFCC00") : Colors.trail}
                    opacity={frac * (isFire ? 0.7 : 0.45)}
                  />
                );
              })}

              {/* Hoop */}
              <G>
                {/* Pole */}
                <Rect x={hoopSX + hw - 4} y={hoopSY - 58} width={8} height={62} fill="#D8D8D8" rx={4} />
                {/* Backboard */}
                <Rect x={hoopSX + hw + 4} y={hoopSY - 48} width={20} height={44} fill="#EBEBEB" rx={3} />
                <Rect x={hoopSX + hw + 6} y={hoopSY - 34} width={16} height={28} fill="none" stroke="#C03030" strokeWidth={2} rx={2} />
                {/* Rim glow */}
                <Ellipse cx={hoopSX} cy={hoopSY} rx={hw + 14} ry={10} fill={Colors.hoop} opacity={0.12} />
                {/* Rim dots */}
                <Circle cx={hoopSX - hw} cy={hoopSY} r={5} fill={Colors.hoopRim} />
                <Circle cx={hoopSX + hw} cy={hoopSY} r={5} fill={Colors.hoopRim} />
                {/* Rim bar */}
                <Line x1={hoopSX - hw + 5} y1={hoopSY} x2={hoopSX + hw - 5} y2={hoopSY} stroke={Colors.hoopRim} strokeWidth={HOOP_RIM_THICK} strokeLinecap="round" />
                <Line x1={hoopSX - hw + 5} y1={hoopSY - 2} x2={hoopSX + hw - 5} y2={hoopSY - 2} stroke={Colors.hoop} strokeWidth={2} strokeLinecap="round" opacity={0.55} />
                {/* Net */}
                {[0, 1, 2, 3, 4, 5].map(i => {
                  const nx = hoopSX - hw + (HOOP_W / 5) * i;
                  const tx = hoopSX + (nx - hoopSX) * 0.5;
                  return <Line key={i} x1={nx} y1={hoopSY + 5} x2={tx} y2={hoopSY + 32} stroke="rgba(255,255,255,0.5)" strokeWidth={1.4} />;
                })}
                <Path d={`M ${hoopSX - hw * 0.5} ${hoopSY + 32} Q ${hoopSX} ${hoopSY + 40} ${hoopSX + hw * 0.5} ${hoopSY + 32}`} fill="none" stroke="rgba(255,255,255,0.5)" strokeWidth={1.4} />
              </G>

              {/* Particles */}
              {particlesR.current.map(p => (
                <Circle key={p.id} cx={p.wx} cy={w2s(p.wy)} r={Math.max(p.size * p.life, 0.5)} fill={p.color} opacity={p.life} />
              ))}

              {/* Ball */}
              <G>
                <Ellipse cx={ballSX} cy={ballSY + BALL_R + 2} rx={BALL_R * 0.8} ry={BALL_R * 0.2} fill="rgba(0,0,0,0.22)" />
                {isFire && <Circle cx={ballSX} cy={ballSY} r={BALL_R + 7} fill="rgba(255,90,0,0.15)" />}
                <Circle cx={ballSX} cy={ballSY} r={BALL_R} fill="url(#ballG)" />
                <Path d={`M ${ballSX - BALL_R} ${ballSY} Q ${ballSX} ${ballSY - BALL_R * 0.43} ${ballSX + BALL_R} ${ballSY}`} fill="none" stroke="rgba(0,0,0,0.4)" strokeWidth={2} />
                <Path d={`M ${ballSX} ${ballSY - BALL_R} Q ${ballSX + BALL_R * 0.43} ${ballSY} ${ballSX} ${ballSY + BALL_R}`} fill="none" stroke="rgba(0,0,0,0.4)" strokeWidth={2} />
              </G>

              {/* Aim dots */}
              {aimDots.map((pt, i) => (
                <Circle key={i} cx={pt.x} cy={pt.y} r={Math.max(3.8 - i * 0.16, 0.8)} fill="#FFF" opacity={(1 - i / aimDots.length) * 0.62} />
              ))}
            </Svg>
          </View>

          {/* HUD */}
          <View style={[ss.hud, { paddingTop: topPad + 8, pointerEvents: "none" }]}>
            <View style={ss.hudRow}>
              <Animated.View style={[ss.hudBox, scoreStyle]}>
                <Text style={ss.hudBig}>{score}</Text>
                <Text style={ss.hudLbl}>SCORE</Text>
              </Animated.View>
              <View style={ss.hearts}>
                {Array.from({ length: MAX_LIVES }).map((_, i) => (
                  <View key={i} style={[ss.heart, { opacity: i < lives ? 1 : 0.18 }]} />
                ))}
              </View>
              <View style={ss.hudBox}>
                <Text style={ss.hudMid}>{height}m</Text>
                <Text style={ss.hudLbl}>HEIGHT</Text>
              </View>
            </View>
            {combo >= 2 && (
              <View style={ss.comboBadge}>
                <Text style={[ss.comboTxt, isFire && ss.fireTxt]}>
                  {isFire ? `FIRE  ×${comboMultiplier(combo)}` : `×${comboMultiplier(combo)}  COMBO`}
                </Text>
              </View>
            )}
          </View>

          {/* Popups */}
          {popMsg != null && (
            <Animated.View style={[ss.popup, popStyle, { pointerEvents: "none" }]}>
              <Text style={ss.popTxt}>{popMsg}</Text>
            </Animated.View>
          )}
          {nearMissVis && (
            <Animated.View style={[ss.nearMiss, nmStyle, { pointerEvents: "none" }]}>
              <Text style={ss.nearTxt}>SO CLOSE!</Text>
            </Animated.View>
          )}

          {/* Idle hint */}
          {phase === "idle" && score === 0 && (
            <View style={[ss.hint, { paddingBottom: botPad + 24, pointerEvents: "none" }]}>
              <View style={ss.hintBox}>
                <Text style={ss.hintTitle}>BASKETBALL</Text>
                <Text style={ss.hintSub}>Drag up and release to shoot</Text>
                <Text style={ss.hintTip}>Chain baskets to build combos</Text>
              </View>
            </View>
          )}
        </Animated.View>
      )}

      {/* Game Over */}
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
  root: { flex: 1, backgroundColor: "#060A14" },
  fill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },

  hud: {
    position: "absolute", top: 0, left: 0, right: 0, paddingHorizontal: 14,
  },
  hudRow: {
    flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    backgroundColor: "rgba(10,14,26,0.9)", borderRadius: 18,
    paddingHorizontal: 20, paddingVertical: 10,
    borderWidth: 1, borderColor: "rgba(255,255,255,0.07)",
  },
  hudBox: { alignItems: "center", minWidth: 66 },
  hudBig: { fontSize: 34, fontWeight: "800", color: "#FFF" },
  hudMid: { fontSize: 22, fontWeight: "700", color: "rgba(255,255,255,0.58)" },
  hudLbl: { fontSize: 8, fontWeight: "600", color: "rgba(255,255,255,0.38)", letterSpacing: 2.5, marginTop: 2 },
  hearts: { flexDirection: "row", gap: 5, alignItems: "center" },
  heart: { width: 13, height: 11, backgroundColor: Colors.lives, borderRadius: 2 },

  comboBadge: {
    alignSelf: "center", marginTop: 7,
    backgroundColor: "rgba(232,98,26,0.12)",
    borderWidth: 1, borderColor: "rgba(232,98,26,0.35)",
    borderRadius: 20, paddingHorizontal: 18, paddingVertical: 5,
  },
  comboTxt: { fontSize: 14, fontWeight: "800", color: Colors.combo, letterSpacing: 1 },
  fireTxt: { color: "#FFAA00" },

  popup: { position: "absolute", top: "35%", left: 0, right: 0, alignItems: "center" },
  popTxt: { fontSize: 30, fontWeight: "800", color: Colors.perfect, letterSpacing: 2 },
  nearMiss: { position: "absolute", top: "43%", left: 0, right: 0, alignItems: "center" },
  nearTxt: { fontSize: 24, fontWeight: "800", color: "#FF5555", letterSpacing: 2 },

  hint: { position: "absolute", bottom: 0, left: 0, right: 0, alignItems: "center" },
  hintBox: {
    backgroundColor: "rgba(10,14,26,0.92)", borderRadius: 22,
    paddingHorizontal: 36, paddingVertical: 20, alignItems: "center",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.08)",
  },
  hintTitle: { fontSize: 20, fontWeight: "800", color: "#FFF", letterSpacing: 4, marginBottom: 7 },
  hintSub: { fontSize: 15, color: Colors.ball, marginBottom: 4 },
  hintTip: { fontSize: 12, color: "rgba(255,255,255,0.4)" },

  overOverlay: {
    position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: "rgba(4,8,16,0.94)",
    justifyContent: "center", alignItems: "center", paddingHorizontal: 24,
  },
  overCard: {
    backgroundColor: "#0D1525", borderRadius: 28, padding: 36,
    width: "100%", maxWidth: 340, alignItems: "center",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.07)",
  },
  overTitle: { fontSize: 30, fontWeight: "800", color: Colors.gameOver, letterSpacing: 4, marginBottom: 26 },
  overStats: { flexDirection: "row", alignItems: "center", gap: 24, marginBottom: 30 },
  overStat: { alignItems: "center" },
  overVal: { fontSize: 38, fontWeight: "800", color: "#FFF" },
  overLbl: { fontSize: 10, fontWeight: "600", color: "rgba(255,255,255,0.4)", letterSpacing: 2, marginTop: 4 },
  overDiv: { width: 1, height: 44, backgroundColor: "rgba(255,255,255,0.08)" },
  btn: { backgroundColor: Colors.button, borderRadius: 15, paddingVertical: 15, width: "100%", alignItems: "center" },
  btnTxt: { fontSize: 16, fontWeight: "800", color: "#FFF", letterSpacing: 3 },
});
