import React, { useRef, useState, useEffect, useCallback } from "react";
import {
  View,
  StyleSheet,
  Dimensions,
  PanResponder,
  Text,
  TouchableOpacity,
  StatusBar,
  Platform,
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

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get("window");

const BALL_RADIUS = 18;
const HOOP_WIDTH = 70;
const HOOP_HEIGHT = 8;
const BACKBOARD_WIDTH = 20;
const BACKBOARD_HEIGHT = 50;
const RIM_RADIUS = 5;
const GRAVITY = 0.45;
const GAME_TICK = 16;
const MAX_LIVES = 5;
const TRAIL_LENGTH = 12;

type GameState = "idle" | "aiming" | "shooting" | "scored" | "missed" | "gameover";

interface Hoop {
  id: number;
  x: number;
  y: number;
  scored: boolean;
  popScale: number;
}

interface Particle {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
}

interface TrailPoint {
  x: number;
  y: number;
  age: number;
}

interface Star {
  x: number;
  y: number;
  size: number;
  opacity: number;
}

function generateStars(): Star[] {
  const stars: Star[] = [];
  for (let i = 0; i < 80; i++) {
    stars.push({
      x: Math.random() * SCREEN_WIDTH,
      y: Math.random() * SCREEN_HEIGHT * 3,
      size: Math.random() * 2 + 0.5,
      opacity: Math.random() * 0.6 + 0.2,
    });
  }
  return stars;
}

const STARS = generateStars();

function generateFirstHoop(): Hoop {
  return {
    id: 0,
    x: SCREEN_WIDTH / 2,
    y: SCREEN_HEIGHT * 0.45,
    scored: false,
    popScale: 1,
  };
}

function generateNextHoop(prev: Hoop, index: number, combo: number): Hoop {
  const zigzag = index % 3;
  let x: number;
  if (zigzag === 0) x = SCREEN_WIDTH * 0.25 + Math.random() * SCREEN_WIDTH * 0.15;
  else if (zigzag === 1) x = SCREEN_WIDTH * 0.6 + Math.random() * SCREEN_WIDTH * 0.15;
  else x = SCREEN_WIDTH * 0.35 + Math.random() * SCREEN_WIDTH * 0.3;

  const baseGap = 180;
  const gap = baseGap + Math.random() * 40 - 20;

  return {
    id: index,
    x,
    y: prev.y - gap,
    scored: false,
    popScale: 1,
  };
}

export default function GameScreen() {
  const insets = useSafeAreaInsets();
  const topPad = Platform.OS === "web" ? 67 : insets.top;
  const bottomPad = Platform.OS === "web" ? 34 : insets.bottom;

  const [gameState, setGameState] = useState<GameState>("idle");
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(0);
  const [lives, setLives] = useState(MAX_LIVES);
  const [height, setHeight] = useState(0);
  const [showPerfect, setShowPerfect] = useState(false);
  const [showComboText, setShowComboText] = useState(false);
  const [comboTextValue, setComboTextValue] = useState(0);

  const gameStateRef = useRef<GameState>("idle");
  const ballX = useRef(SCREEN_WIDTH / 2);
  const ballY = useRef(SCREEN_HEIGHT * 0.75);
  const ballVX = useRef(0);
  const ballVY = useRef(0);
  const cameraY = useRef(0);
  const scoreRef = useRef(0);
  const comboRef = useRef(0);
  const livesRef = useRef(MAX_LIVES);
  const hoopsRef = useRef<Hoop[]>([]);
  const particlesRef = useRef<Particle[]>([]);
  const trailRef = useRef<TrailPoint[]>([]);
  const nextHoopIndex = useRef(1);
  const gameLoopRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const particleIdRef = useRef(0);
  const aimStart = useRef({ x: 0, y: 0 });
  const currentAim = useRef({ x: 0, y: 0 });

  const [renderTick, setRenderTick] = useState(0);

  const scoreScale = useSharedValue(1);
  const comboScale = useSharedValue(1);
  const perfectOpacity = useSharedValue(0);
  const comboOpacity = useSharedValue(0);
  const shakeX = useSharedValue(0);
  const shakeY = useSharedValue(0);

  const scoreAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scoreScale.value }],
  }));

  const comboAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: comboScale.value }],
    opacity: comboOpacity.value,
  }));

  const perfectAnimStyle = useAnimatedStyle(() => ({
    opacity: perfectOpacity.value,
    transform: [{ scale: perfectOpacity.value }],
  }));

  const containerAnimStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: shakeX.value },
      { translateY: shakeY.value },
    ],
  }));

  const triggerScreenShake = useCallback(() => {
    shakeX.value = withSequence(
      withTiming(6, { duration: 50 }),
      withTiming(-6, { duration: 50 }),
      withTiming(4, { duration: 50 }),
      withTiming(-4, { duration: 50 }),
      withTiming(0, { duration: 50 })
    );
    shakeY.value = withSequence(
      withTiming(-5, { duration: 50 }),
      withTiming(5, { duration: 50 }),
      withTiming(-3, { duration: 50 }),
      withTiming(3, { duration: 50 }),
      withTiming(0, { duration: 50 })
    );
  }, []);

  const animateScore = useCallback(() => {
    scoreScale.value = withSequence(
      withSpring(1.4, { damping: 4, stiffness: 300 }),
      withSpring(1, { damping: 8, stiffness: 200 })
    );
  }, []);

  const animateCombo = useCallback((val: number) => {
    setComboTextValue(val);
    setShowComboText(true);
    comboOpacity.value = withSequence(
      withTiming(1, { duration: 150 }),
      withTiming(1, { duration: 600 }),
      withTiming(0, { duration: 300 })
    );
    comboScale.value = withSequence(
      withSpring(1.5, { damping: 4 }),
      withSpring(1.2, { damping: 8 })
    );
    setTimeout(() => setShowComboText(false), 1100);
  }, []);

  const animatePerfect = useCallback(() => {
    setShowPerfect(true);
    perfectOpacity.value = withSequence(
      withTiming(1, { duration: 200 }),
      withTiming(1, { duration: 700 }),
      withTiming(0, { duration: 300 })
    );
    setTimeout(() => setShowPerfect(false), 1200);
  }, []);

  const spawnParticles = useCallback((x: number, y: number, isPerfect: boolean) => {
    const count = isPerfect ? 20 : 12;
    const newParticles: Particle[] = [];
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5;
      const speed = isPerfect ? Math.random() * 6 + 3 : Math.random() * 4 + 2;
      newParticles.push({
        id: particleIdRef.current++,
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 2,
        life: 1,
        maxLife: isPerfect ? 0.8 + Math.random() * 0.4 : 0.5 + Math.random() * 0.3,
        color: isPerfect
          ? Math.random() > 0.5 ? Colors.perfectParticle : "#FFF"
          : Math.random() > 0.5 ? Colors.particle : Colors.ball,
        size: isPerfect ? Math.random() * 7 + 3 : Math.random() * 5 + 2,
      });
    }
    particlesRef.current = [...particlesRef.current, ...newParticles];
  }, []);

  const checkHoopCollision = useCallback(() => {
    const bx = ballX.current;
    const by = ballY.current + cameraY.current;

    for (let i = 0; i < hoopsRef.current.length; i++) {
      const hoop = hoopsRef.current[i];
      if (hoop.scored) continue;

      const leftRim = hoop.x - HOOP_WIDTH / 2;
      const rightRim = hoop.x + HOOP_WIDTH / 2;
      const rimY = hoop.y;

      if (ballVY.current > 0 && by > rimY - 20 && by < rimY + 20) {
        if (bx > leftRim + BALL_RADIUS && bx < rightRim - BALL_RADIUS) {
          const centerDist = Math.abs(bx - hoop.x);
          const isPerfect = centerDist < 12;

          hoop.scored = true;
          scoreRef.current += isPerfect ? 3 : 1;
          comboRef.current += 1;

          setScore(scoreRef.current);
          setCombo(comboRef.current);
          setHeight(Math.floor(nextHoopIndex.current * 15));

          const screenBallY = bx;
          const screenBallX = bx;

          spawnParticles(
            bx,
            by - cameraY.current,
            isPerfect
          );

          if (isPerfect) {
            runOnJS(animatePerfect)();
            setTimeout(() => {
              try { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); } catch {}
            }, 0);
          } else {
            setTimeout(() => {
              try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); } catch {}
            }, 0);
          }

          runOnJS(triggerScreenShake)();
          runOnJS(animateScore)();

          if (comboRef.current >= 2) {
            runOnJS(animateCombo)(comboRef.current);
          }

          cameraY.current = hoop.y - SCREEN_HEIGHT * 0.55;

          const newHoop = generateNextHoop(hoop, nextHoopIndex.current, comboRef.current);
          nextHoopIndex.current++;
          hoopsRef.current = [...hoopsRef.current.filter(h => !h.scored || h.id >= i - 1), newHoop];

          gameStateRef.current = "scored";
          setGameState("scored");

          return true;
        } else if (bx < leftRim + BALL_RADIUS || bx > rightRim - BALL_RADIUS) {
          if (by > rimY - 5 && by < rimY + 5) {
            ballVY.current *= -0.5;
            ballVX.current *= 0.7;
          }
        }
      }
    }
    return false;
  }, [spawnParticles, animatePerfect, triggerScreenShake, animateScore, animateCombo]);

  const checkMiss = useCallback(() => {
    const by = ballY.current + cameraY.current;

    if (ballY.current > SCREEN_HEIGHT + 100) {
      livesRef.current -= 1;
      comboRef.current = 0;
      setLives(livesRef.current);
      setCombo(0);

      setTimeout(() => {
        try { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error); } catch {}
      }, 0);

      if (livesRef.current <= 0) {
        gameStateRef.current = "gameover";
        setGameState("gameover");
        if (gameLoopRef.current) {
          clearInterval(gameLoopRef.current);
          gameLoopRef.current = null;
        }
      } else {
        const targetHoop = hoopsRef.current.find(h => !h.scored);
        if (targetHoop) {
          ballX.current = targetHoop.x;
          ballY.current = targetHoop.y - cameraY.current + 150;
        } else {
          ballX.current = SCREEN_WIDTH / 2;
          ballY.current = SCREEN_HEIGHT * 0.75;
        }
        ballVX.current = 0;
        ballVY.current = 0;
        trailRef.current = [];
        gameStateRef.current = "idle";
        setGameState("idle");
      }
    }
  }, []);

  const gameLoop = useCallback(() => {
    if (gameStateRef.current !== "shooting" && gameStateRef.current !== "scored") return;

    ballVY.current += GRAVITY;
    ballX.current += ballVX.current;
    ballY.current += ballVY.current;

    trailRef.current = [
      { x: ballX.current, y: ballY.current, age: 0 },
      ...trailRef.current.slice(0, TRAIL_LENGTH - 1).map(p => ({ ...p, age: p.age + 1 })),
    ];

    particlesRef.current = particlesRef.current
      .map(p => ({
        ...p,
        x: p.x + p.vx,
        y: p.y + p.vy,
        vy: p.vy + 0.15,
        life: p.life - 0.025,
      }))
      .filter(p => p.life > 0);

    if (ballX.current - BALL_RADIUS < 0) {
      ballX.current = BALL_RADIUS;
      ballVX.current = Math.abs(ballVX.current) * 0.7;
    }
    if (ballX.current + BALL_RADIUS > SCREEN_WIDTH) {
      ballX.current = SCREEN_WIDTH - BALL_RADIUS;
      ballVX.current = -Math.abs(ballVX.current) * 0.7;
    }

    const scored = checkHoopCollision();

    if (!scored) {
      checkMiss();
    }

    if (gameStateRef.current === "scored") {
      gameStateRef.current = "idle";
      setGameState("idle");
    }

    setRenderTick(t => t + 1);
  }, [checkHoopCollision, checkMiss]);

  const startGame = useCallback(() => {
    scoreRef.current = 0;
    comboRef.current = 0;
    livesRef.current = MAX_LIVES;
    nextHoopIndex.current = 1;
    cameraY.current = 0;
    ballVX.current = 0;
    ballVY.current = 0;
    trailRef.current = [];
    particlesRef.current = [];

    const firstHoop = generateFirstHoop();
    const secondHoop = generateNextHoop(firstHoop, 1, 0);
    hoopsRef.current = [firstHoop, secondHoop];
    nextHoopIndex.current = 2;

    ballX.current = SCREEN_WIDTH / 2;
    ballY.current = firstHoop.y - cameraY.current + 160;

    setScore(0);
    setCombo(0);
    setLives(MAX_LIVES);
    setHeight(0);

    gameStateRef.current = "idle";
    setGameState("idle");

    if (gameLoopRef.current) clearInterval(gameLoopRef.current);
    gameLoopRef.current = setInterval(gameLoop, GAME_TICK);
  }, [gameLoop]);

  useEffect(() => {
    startGame();
    return () => {
      if (gameLoopRef.current) clearInterval(gameLoopRef.current);
    };
  }, []);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,

      onPanResponderGrant: (e) => {
        if (gameStateRef.current !== "idle") return;
        aimStart.current = {
          x: e.nativeEvent.locationX,
          y: e.nativeEvent.locationY,
        };
        currentAim.current = {
          x: e.nativeEvent.locationX,
          y: e.nativeEvent.locationY,
        };
        gameStateRef.current = "aiming";
        setGameState("aiming");
      },

      onPanResponderMove: (e) => {
        if (gameStateRef.current !== "aiming") return;
        currentAim.current = {
          x: e.nativeEvent.locationX,
          y: e.nativeEvent.locationY,
        };
        setRenderTick(t => t + 1);
      },

      onPanResponderRelease: (e) => {
        if (gameStateRef.current !== "aiming") return;

        const dx = aimStart.current.x - e.nativeEvent.locationX;
        const dy = aimStart.current.y - e.nativeEvent.locationY;
        const dist = Math.sqrt(dx * dx + dy * dy);

        if (dist < 10) {
          gameStateRef.current = "idle";
          setGameState("idle");
          return;
        }

        const power = Math.min(dist / 8, 16);
        const angle = Math.atan2(dy, dx);

        ballVX.current = Math.cos(angle) * power;
        ballVY.current = Math.sin(angle) * power;

        trailRef.current = [];

        gameStateRef.current = "shooting";
        setGameState("shooting");

        try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); } catch {}
      },

      onPanResponderTerminate: () => {
        if (gameStateRef.current === "aiming") {
          gameStateRef.current = "idle";
          setGameState("idle");
        }
      },
    })
  ).current;

  const isAiming = gameState === "aiming";

  const getAimTrajectory = () => {
    if (!isAiming) return [];

    const dx = aimStart.current.x - currentAim.current.x;
    const dy = aimStart.current.y - currentAim.current.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 10) return [];

    const power = Math.min(dist / 8, 16);
    const angle = Math.atan2(dy, dx);
    const vx = Math.cos(angle) * power;
    const vy = Math.sin(angle) * power;

    const points: { x: number; y: number }[] = [];
    let px = ballX.current;
    let py = ballY.current;
    let pvx = vx;
    let pvy = vy;

    for (let i = 0; i < 20; i++) {
      pvy += GRAVITY;
      px += pvx;
      py += pvy;
      if (i % 2 === 0) {
        points.push({ x: px, y: py });
      }
    }
    return points;
  };

  const aimPoints = isAiming ? getAimTrajectory() : [];

  const visibleHoops = hoopsRef.current.filter(h => {
    const screenY = h.y - cameraY.current;
    return screenY > -100 && screenY < SCREEN_HEIGHT + 100;
  });

  const visibleStars = STARS.filter(s => {
    const sy = s.y - cameraY.current * 0.3;
    return sy > -50 && sy < SCREEN_HEIGHT + 50;
  });

  const renderHoop = (hoop: Hoop) => {
    const sx = hoop.x;
    const sy = hoop.y - cameraY.current;
    const hw = HOOP_WIDTH / 2;
    const rimR = 4;
    const netLines = 5;

    return (
      <G key={hoop.id}>
        <Rect
          x={sx + hw - 4}
          y={sy - BACKBOARD_HEIGHT / 2}
          width={BACKBOARD_WIDTH}
          height={BACKBOARD_HEIGHT}
          fill="#FFFFFF"
          rx={2}
          opacity={0.95}
        />
        <Rect
          x={sx + hw - 2}
          y={sy - 22}
          width={BACKBOARD_WIDTH - 4}
          height={38}
          fill="none"
          stroke={Colors.backboardOutline}
          strokeWidth={2}
          rx={1}
        />
        <Line
          x1={sx - hw + rimR}
          y1={sy}
          x2={sx + hw - rimR}
          y2={sy}
          stroke={Colors.hoopRim}
          strokeWidth={HOOP_HEIGHT}
          strokeLinecap="round"
        />
        <Circle cx={sx - hw} cy={sy} r={rimR} fill={Colors.hoopRim} />
        <Circle cx={sx + hw} cy={sy} r={rimR} fill={Colors.hoopRim} />
        <Line
          x1={sx - hw + rimR}
          y1={sy}
          x2={sx + hw - rimR}
          y2={sy}
          stroke={Colors.hoop}
          strokeWidth={3}
          strokeLinecap="round"
          opacity={0.7}
        />

        {Array.from({ length: netLines }).map((_, i) => {
          const nx = sx - hw + (HOOP_WIDTH / (netLines - 1)) * i;
          return (
            <Line
              key={i}
              x1={nx}
              y1={sy + rimR}
              x2={sx + (nx - sx) * 0.5}
              y2={sy + 28}
              stroke={Colors.hoopNet}
              strokeWidth={1.5}
              opacity={0.7}
            />
          );
        })}
        <Path
          d={`M ${sx - hw * 0.6} ${sy + 28} Q ${sx} ${sy + 36} ${sx + hw * 0.6} ${sy + 28}`}
          fill="none"
          stroke={Colors.hoopNet}
          strokeWidth={1.5}
          opacity={0.7}
        />
      </G>
    );
  };

  const renderBall = () => {
    const bx = ballX.current;
    const by = ballY.current;
    const r = BALL_RADIUS;

    return (
      <G>
        <Defs>
          <RadialGradient id="ballGrad" cx="35%" cy="30%" r="65%">
            <Stop offset="0%" stopColor={Colors.ballHighlight} />
            <Stop offset="50%" stopColor={Colors.ball} />
            <Stop offset="100%" stopColor={Colors.ballShadow} />
          </RadialGradient>
        </Defs>

        <Ellipse
          cx={bx}
          cy={by + r}
          rx={r * 0.9}
          ry={r * 0.25}
          fill="rgba(0,0,0,0.3)"
          opacity={0.5}
        />

        <Circle cx={bx} cy={by} r={r} fill="url(#ballGrad)" />

        <Path
          d={`M ${bx - r} ${by} Q ${bx} ${by - r * 0.4} ${bx + r} ${by}`}
          fill="none"
          stroke={Colors.ballStripe}
          strokeWidth={2}
          opacity={0.6}
        />
        <Path
          d={`M ${bx} ${by - r} Q ${bx + r * 0.4} ${by} ${bx} ${by + r}`}
          fill="none"
          stroke={Colors.ballStripe}
          strokeWidth={2}
          opacity={0.6}
        />
      </G>
    );
  };

  return (
    <View style={[styles.container]}>
      <StatusBar hidden />
      <Animated.View style={[styles.gameArea, containerAnimStyle]}>
        <View style={styles.svgContainer} {...panResponder.panHandlers}>
          <Svg width={SCREEN_WIDTH} height={SCREEN_HEIGHT}>
            <Defs>
              <LinearGradient id="bgGrad" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={Colors.backgroundGradientTop} />
                <Stop offset="100%" stopColor={Colors.backgroundGradientBottom} />
              </LinearGradient>
            </Defs>

            <Rect x={0} y={0} width={SCREEN_WIDTH} height={SCREEN_HEIGHT} fill="url(#bgGrad)" />

            {visibleStars.map((star, i) => (
              <Circle
                key={i}
                cx={star.x}
                cy={star.y - cameraY.current * 0.3}
                r={star.size}
                fill="#FFFFFF"
                opacity={star.opacity}
              />
            ))}

            {trailRef.current.map((point, i) => {
              const opacity = (1 - point.age / TRAIL_LENGTH) * 0.6;
              const size = BALL_RADIUS * (1 - point.age / TRAIL_LENGTH) * 0.8;
              return (
                <Circle
                  key={i}
                  cx={point.x}
                  cy={point.y}
                  r={Math.max(size, 1)}
                  fill={Colors.trail}
                  opacity={opacity}
                />
              );
            })}

            {visibleHoops.map(hoop => renderHoop(hoop))}

            {particlesRef.current.map(p => (
              <Circle
                key={p.id}
                cx={p.x}
                cy={p.y}
                r={p.size * p.life}
                fill={p.color}
                opacity={p.life}
              />
            ))}

            {renderBall()}

            {isAiming && aimPoints.length > 0 && (
              <G>
                {aimPoints.map((pt, i) => (
                  <Circle
                    key={i}
                    cx={pt.x}
                    cy={pt.y}
                    r={3 - i * 0.1}
                    fill={Colors.aimDot}
                    opacity={(1 - i / aimPoints.length) * 0.8}
                  />
                ))}
              </G>
            )}
          </Svg>
        </View>

        <View style={[styles.uiOverlay, { paddingTop: topPad + 10 }]}>
          <View style={styles.topRow}>
            <View style={styles.statsBox}>
              <Animated.Text style={[styles.scoreText, scoreAnimStyle]}>
                {score}
              </Animated.Text>
              <Text style={styles.statLabel}>SCORE</Text>
            </View>

            <View style={styles.livesBox}>
              {Array.from({ length: MAX_LIVES }).map((_, i) => (
                <View
                  key={i}
                  style={[
                    styles.lifeHeart,
                    { opacity: i < lives ? 1 : 0.2 },
                  ]}
                />
              ))}
            </View>

            <View style={styles.statsBox}>
              <Text style={styles.heightText}>{height}m</Text>
              <Text style={styles.statLabel}>HEIGHT</Text>
            </View>
          </View>

          {combo >= 2 && (
            <View style={styles.comboContainer}>
              <Text style={styles.comboText}>x{combo}</Text>
            </View>
          )}
        </View>

        {showComboText && comboTextValue >= 2 && (
          <Animated.View style={[styles.comboPopup, comboAnimStyle]}>
            <Text style={styles.comboPopupText}>
              {comboTextValue >= 5 ? "ON FIRE!" : comboTextValue >= 3 ? "HOT STREAK!" : "COMBO!"}
            </Text>
            <Text style={styles.comboPopupCount}>x{comboTextValue}</Text>
          </Animated.View>
        )}

        {showPerfect && (
          <Animated.View style={[styles.perfectPopup, perfectAnimStyle]}>
            <Text style={styles.perfectText}>PERFECT!</Text>
            <Text style={styles.perfectSubText}>+3</Text>
          </Animated.View>
        )}

        {gameState === "idle" && score === 0 && (
          <View style={[styles.instructionOverlay, { paddingBottom: bottomPad + 20 }]}>
            <View style={styles.instructionBox}>
              <Text style={styles.instructionTitle}>BASKETBALL</Text>
              <Text style={styles.instructionText}>Swipe UP to shoot</Text>
              <Text style={styles.instructionSub}>Chain hoops for combos!</Text>
            </View>
          </View>
        )}
      </Animated.View>

      {gameState === "gameover" && (
        <View style={[styles.gameOverOverlay, { paddingTop: topPad, paddingBottom: bottomPad }]}>
          <View style={styles.gameOverCard}>
            <Text style={styles.gameOverTitle}>GAME OVER</Text>
            <View style={styles.gameOverStats}>
              <View style={styles.gameOverStat}>
                <Text style={styles.gameOverStatValue}>{score}</Text>
                <Text style={styles.gameOverStatLabel}>SCORE</Text>
              </View>
              <View style={styles.gameOverDivider} />
              <View style={styles.gameOverStat}>
                <Text style={styles.gameOverStatValue}>{height}m</Text>
                <Text style={styles.gameOverStatLabel}>HEIGHT</Text>
              </View>
            </View>
            <TouchableOpacity style={styles.restartButton} onPress={startGame} activeOpacity={0.8}>
              <Text style={styles.restartButtonText}>PLAY AGAIN</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  gameArea: {
    flex: 1,
  },
  svgContainer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  uiOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 16,
    pointerEvents: "none",
  },
  topRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: Colors.uiBackground,
    borderRadius: 16,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: Colors.uiBorder,
  },
  statsBox: {
    alignItems: "center",
    minWidth: 60,
  },
  scoreText: {
    fontSize: 32,
    fontWeight: "800",
    color: Colors.score,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1,
  },
  heightText: {
    fontSize: 24,
    fontWeight: "700",
    color: Colors.uiDim,
    fontFamily: "Inter_600SemiBold",
  },
  statLabel: {
    fontSize: 9,
    fontWeight: "600",
    color: Colors.uiDim,
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 2,
    marginTop: 2,
  },
  livesBox: {
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
  },
  lifeHeart: {
    width: 14,
    height: 12,
    backgroundColor: Colors.lives,
    borderRadius: 2,
  },
  comboContainer: {
    alignSelf: "center",
    marginTop: 8,
    backgroundColor: "rgba(232, 98, 26, 0.15)",
    borderWidth: 1,
    borderColor: "rgba(232, 98, 26, 0.4)",
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 4,
  },
  comboText: {
    fontSize: 18,
    fontWeight: "800",
    color: Colors.combo,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1,
  },
  comboPopup: {
    position: "absolute",
    top: "35%",
    left: 0,
    right: 0,
    alignItems: "center",
    pointerEvents: "none",
  },
  comboPopupText: {
    fontSize: 28,
    fontWeight: "800",
    color: Colors.combo,
    fontFamily: "Inter_700Bold",
    letterSpacing: 2,
  },
  comboPopupCount: {
    fontSize: 20,
    fontWeight: "700",
    color: "#FFF",
    fontFamily: "Inter_700Bold",
  },
  perfectPopup: {
    position: "absolute",
    top: "42%",
    left: 0,
    right: 0,
    alignItems: "center",
    pointerEvents: "none",
  },
  perfectText: {
    fontSize: 36,
    fontWeight: "800",
    color: Colors.perfect,
    fontFamily: "Inter_700Bold",
    letterSpacing: 3,
  },
  perfectSubText: {
    fontSize: 22,
    fontWeight: "700",
    color: Colors.perfect,
    fontFamily: "Inter_700Bold",
  },
  instructionOverlay: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    pointerEvents: "none",
  },
  instructionBox: {
    backgroundColor: Colors.uiBackground,
    borderRadius: 20,
    paddingHorizontal: 32,
    paddingVertical: 20,
    alignItems: "center",
    borderWidth: 1,
    borderColor: Colors.uiBorder,
    marginBottom: 20,
  },
  instructionTitle: {
    fontSize: 22,
    fontWeight: "800",
    color: "#FFF",
    fontFamily: "Inter_700Bold",
    letterSpacing: 4,
    marginBottom: 8,
  },
  instructionText: {
    fontSize: 16,
    color: Colors.ball,
    fontFamily: "Inter_600SemiBold",
    marginBottom: 4,
  },
  instructionSub: {
    fontSize: 13,
    color: Colors.uiDim,
    fontFamily: "Inter_400Regular",
  },
  gameOverOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(5, 8, 16, 0.92)",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
  },
  gameOverCard: {
    backgroundColor: "#0D1525",
    borderRadius: 28,
    padding: 36,
    width: "100%",
    maxWidth: 340,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.08)",
  },
  gameOverTitle: {
    fontSize: 32,
    fontWeight: "800",
    color: Colors.gameOver,
    fontFamily: "Inter_700Bold",
    letterSpacing: 4,
    marginBottom: 28,
  },
  gameOverStats: {
    flexDirection: "row",
    alignItems: "center",
    gap: 24,
    marginBottom: 32,
  },
  gameOverStat: {
    alignItems: "center",
  },
  gameOverStatValue: {
    fontSize: 36,
    fontWeight: "800",
    color: "#FFF",
    fontFamily: "Inter_700Bold",
  },
  gameOverStatLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: Colors.uiDim,
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 2,
    marginTop: 4,
  },
  gameOverDivider: {
    width: 1,
    height: 40,
    backgroundColor: Colors.uiBorder,
  },
  restartButton: {
    backgroundColor: Colors.button,
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: 48,
    width: "100%",
    alignItems: "center",
    elevation: 4,
  },
  restartButtonText: {
    fontSize: 16,
    fontWeight: "800",
    color: Colors.buttonText,
    fontFamily: "Inter_700Bold",
    letterSpacing: 3,
  },
});
