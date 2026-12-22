import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  PanResponder,
  Platform,
  LayoutChangeEvent,
  useWindowDimensions,
} from 'react-native';
import Svg, {
  Polygon,
  Polyline,
  Line,
  Circle,
  G,
  Text as SvgText,
  Defs,
  LinearGradient,
  Stop,
} from 'react-native-svg';
import {
  BathroomDimensions,
  BathroomDoorConfig,
  BathroomWindowConfig,
  DEFAULT_WINDOW_CONFIG,
  DevicePlacement,
  DoorWall,
} from '../types/bathroom';
import {
  Bathroom3DMath,
  CameraOptions,
  ProjectedPolygon,
} from '../utils/bathroom3DMath';
import { BathroomPlacementEngine } from '../services/BathroomPlacementEngine';
import { colors, borderRadius, spacing, shadows } from '../utils/theme';
import { RadarVolumetricLegend } from './RadarVolumetricVisualization';
import {
  RotateCcw,
  ZoomIn,
  ZoomOut,
  Eye,
  Layers,
  Radio,
  DoorOpen,
  DoorClosed,
  Maximize2,
  Minimize2,
  Compass,
  Sparkles,
  Move,
  AlertTriangle,
} from 'lucide-react-native';

// Helper to format 3D wall name to intuitive Front, Back, Right, Left
const formatWallName = (wall: DoorWall): string => {
  switch (wall) {
    case 'TOP':
      return 'Front';
    case 'BOTTOM':
      return 'Back';
    case 'RIGHT':
      return 'Right';
    case 'LEFT':
      return 'Left';
  }
};

interface Bathroom3DCanvasProps {
  dimensions: BathroomDimensions;
  door: BathroomDoorConfig;
  window?: BathroomWindowConfig;
  device: DevicePlacement;
  showRadar?: boolean;
  showFixtures?: boolean;
  onDoorToggle?: () => void;
  onDeviceChange?: (device: DevicePlacement) => void;
  height?: number;
}

export const Bathroom3DCanvas: React.FC<Bathroom3DCanvasProps> = ({
  dimensions,
  door,
  window: windowConfig = DEFAULT_WINDOW_CONFIG,
  device,
  showRadar = true,
  showFixtures = true,
  onDoorToggle,
  onDeviceChange,
  height = 360,
}) => {
  const { width: windowWidth } = useWindowDimensions();
  const [layoutWidth, setLayoutWidth] = useState(0);
  const currentWidth = layoutWidth > 0 ? layoutWidth : windowWidth;
  const isMobile = currentWidth < 680;
  const isCompact = currentWidth < 480;
  const isSmall = currentWidth < 380;

  const [isFitScreen, setIsFitScreen] = useState(false);
  const [doorWarning, setDoorWarning] = useState<string | null>(null);
  const doorWarningTimerRef = useRef<any>(null);

  // Compute effective viewport height based on fit-to-screen mode and mobile screen width
  const effectiveHeight = isFitScreen
    ? Math.min(680, Math.max(480, currentWidth * 1.15))
    : isMobile
    ? Math.max(340, Math.min(420, currentWidth * 0.92))
    : Math.max(420, Math.min(520, currentWidth * 0.58));

  const [camera, setCamera] = useState<CameraOptions>({
    yawDeg: 42,
    pitchDeg: 34,
    zoom: 1.0,
    panX: 0,
    panY: 0,
    isTopDown: false,
  });

  const [transparentWalls, setTransparentWalls] = useState(true);
  const [radarVisible, setRadarVisible] = useState(showRadar);

  // FMCW Radar animated travelling pulse phase (0.0 to 1.0)
  const [pulsePhase, setPulsePhase] = useState(0);
  const pulseAnimRef = useRef<number | null>(null);

  useEffect(() => {
    if (!radarVisible) {
      setPulsePhase(0);
      return;
    }

    let isMounted = true;
    const cycleDuration = 2200; // 2.2 seconds per sweep cycle
    let startTimestamp: number | null = null;
    let lastPaintTimestamp = 0;
    // Throttle full SVG 3D re-renders (~15fps on mobile) to prevent UI thread saturation / ANRs
    const minFrameIntervalMs = Platform.OS === 'web' ? 33 : 66;

    const loop = (timestamp: number) => {
      if (!isMounted) return;
      try {
        const { SystemRecoveryEngine } = require('../services/SystemRecoveryEngine');
        if (SystemRecoveryEngine?.isEmergencyPriorityActive?.()) {
          pulseAnimRef.current = requestAnimationFrame(loop);
          return;
        }
      } catch {}
      if (!startTimestamp) startTimestamp = timestamp;
      if (timestamp - lastPaintTimestamp >= minFrameIntervalMs) {
        lastPaintTimestamp = timestamp;
        const elapsed = timestamp - startTimestamp;
        const phase = (elapsed % cycleDuration) / cycleDuration;
        setPulsePhase(phase);
      }
      pulseAnimRef.current = requestAnimationFrame(loop);
    };

    pulseAnimRef.current = requestAnimationFrame(loop);

    return () => {
      isMounted = false;
      if (pulseAnimRef.current) {
        cancelAnimationFrame(pulseAnimRef.current);
        pulseAnimRef.current = null;
      }
    };
  }, [radarVisible]);

  // Keep camera & device refs for gesture handler
  const cameraRef = useRef(camera);
  cameraRef.current = camera;

  const deviceRef = useRef(device);
  deviceRef.current = device;

  const dimensionsRef = useRef(dimensions);
  dimensionsRef.current = dimensions;

  const doorRef = useRef(door);
  doorRef.current = door;

  const onDeviceChangeRef = useRef(onDeviceChange);
  onDeviceChangeRef.current = onDeviceChange;

  // Snapshot camera orientation when a drag gesture begins
  const startGestureRef = useRef({
    yaw: 42,
    pitch: 34,
    panX: 0,
    panY: 0,
  });

  // Drag & drop state for the WSG-01 device
  const [isDraggingDevice, setIsDraggingDevice] = useState(false);
  const isDraggingDeviceRef = useRef(false);
  const [dragHoverWall, setDragHoverWall] = useState<DoorWall | null>(null);
  const dragHoverWallRef = useRef<DoorWall | null>(null);
  const startTouchRef = useRef({ x: 0, y: 0 });
  const startHeightRef = useRef(device.mountingHeight);

  // Smoothly animated dimensions for scaling transitions between presets
  const [animatedDims, setAnimatedDims] = useState<BathroomDimensions>(dimensions);
  const animFrameRef = useRef<number | null>(null);
  const animCurrentRef = useRef(dimensions);

  useEffect(() => {
    const startL = animCurrentRef.current.length;
    const startW = animCurrentRef.current.width;
    const startH = animCurrentRef.current.height;
    const targetL = dimensions.length;
    const targetW = dimensions.width;
    const targetH = dimensions.height;

    if (
      Math.abs(startL - targetL) < 0.01 &&
      Math.abs(startW - targetW) < 0.01 &&
      Math.abs(startH - targetH) < 0.01
    ) {
      return;
    }

    const duration = 400; // 400ms smooth expansion/shrink
    const startTime = Date.now();

    const animate = () => {
      const elapsed = Date.now() - startTime;
      const progress = Math.min(1, elapsed / duration);
      // Ease-out cubic curve
      const ease = 1 - Math.pow(1 - progress, 3);

      const curL = Math.round((startL + (targetL - startL) * ease) * 100) / 100;
      const curW = Math.round((startW + (targetW - startW) * ease) * 100) / 100;
      const curH = Math.round((startH + (targetH - startH) * ease) * 100) / 100;

      const nextDims = { length: curL, width: curW, height: curH };
      animCurrentRef.current = nextDims;
      setAnimatedDims(nextDims);

      if (progress < 1) {
        animFrameRef.current = requestAnimationFrame(animate);
      }
    };

    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
    }
    animFrameRef.current = requestAnimationFrame(animate);

    return () => {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
      }
    };
  }, [dimensions.length, dimensions.width, dimensions.height]);

  // Calculate 2D projected screen coordinate of the WSG-01 sensor
  const deviceScreenPos = useMemo(() => {
    const worldCoords = Bathroom3DMath.getDeviceWorldCoordinates(animatedDims, device);
    return Bathroom3DMath.projectPoint(worldCoords, camera, layoutWidth, effectiveHeight);
  }, [animatedDims, device, camera, layoutWidth, effectiveHeight]);

  const deviceScreenPosRef = useRef(deviceScreenPos);
  deviceScreenPosRef.current = deviceScreenPos;

  // Helper to get 2D projected coordinates of the 4 wall centers and wall vector axes
  const getWallProjectionMetrics = (
    dims: BathroomDimensions,
    cam: CameraOptions,
    w: number,
    h: number,
    wall: DoorWall
  ) => {
    const halfW = dims.width / 2;
    const halfL = dims.length / 2;
    const midH = 1.8;

    // Get 3D start point (ratio 0.0) and end point (ratio 1.0) along the wall
    let pStart: { x: number; y: number; z: number };
    let pEnd: { x: number; y: number; z: number };

    switch (wall) {
      case 'TOP': // Front wall: from left (-halfW) to right (+halfW) at y = +halfL
        pStart = { x: -halfW, y: halfL, z: midH };
        pEnd = { x: halfW, y: halfL, z: midH };
        break;
      case 'BOTTOM': // Back wall: from left (-halfW) to right (+halfW) at y = -halfL
        pStart = { x: -halfW, y: -halfL, z: midH };
        pEnd = { x: halfW, y: -halfL, z: midH };
        break;
      case 'LEFT': // Left wall: from back (-halfL) to front (+halfL) at x = -halfW
        pStart = { x: -halfW, y: -halfL, z: midH };
        pEnd = { x: -halfW, y: halfL, z: midH };
        break;
      case 'RIGHT': // Right wall: from back (-halfL) to front (+halfL) at x = +halfW
        pStart = { x: halfW, y: -halfL, z: midH };
        pEnd = { x: halfW, y: halfL, z: midH };
        break;
    }

    const projStart = Bathroom3DMath.projectPoint(pStart, cam, w, h);
    const projEnd = Bathroom3DMath.projectPoint(pEnd, cam, w, h);

    return { projStart, projEnd };
  };

  const getProjectedWallCenters = (
    dims: BathroomDimensions,
    cam: CameraOptions,
    w: number,
    h: number
  ): Record<DoorWall, { x: number; y: number }> => {
    const halfW = dims.width / 2;
    const halfL = dims.length / 2;
    const midH = 1.8;

    return {
      TOP: Bathroom3DMath.projectPoint({ x: 0, y: halfL, z: midH }, cam, w, h),
      BOTTOM: Bathroom3DMath.projectPoint({ x: 0, y: -halfL, z: midH }, cam, w, h),
      LEFT: Bathroom3DMath.projectPoint({ x: -halfW, y: 0, z: midH }, cam, w, h),
      RIGHT: Bathroom3DMath.projectPoint({ x: halfW, y: 0, z: midH }, cam, w, h),
    };
  };

  // Track initial ratio when dragging starts
  const startOffsetRatioRef = useRef(device.offsetRatio);

  // Touch / Drag PanResponder: locks current wall and adjusts local horizontal position & mounting height
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (evt) => {
          const { locationX, locationY } = evt.nativeEvent;
          startTouchRef.current = { x: locationX, y: locationY };
          startHeightRef.current = deviceRef.current.mountingHeight;
          startOffsetRatioRef.current = deviceRef.current.offsetRatio;

          // Check if touch is on or near the WSG-01 device (within 48px radius)
          const devX = deviceScreenPosRef.current.x;
          const devY = deviceScreenPosRef.current.y;
          const distToDev = Math.hypot(locationX - devX, locationY - devY);

          if (distToDev <= 48) {
            isDraggingDeviceRef.current = true;
            setIsDraggingDevice(true);
            // STABLE WALL LOCK: Always lock to the currently configured wall during drag.
            // Never switch walls based on nearest distance while dragging!
            dragHoverWallRef.current = deviceRef.current.wall;
            setDragHoverWall(deviceRef.current.wall);
          } else {
            isDraggingDeviceRef.current = false;
            setIsDraggingDevice(false);
            dragHoverWallRef.current = null;
            setDragHoverWall(null);
            startGestureRef.current = {
              yaw: cameraRef.current.yawDeg,
              pitch: cameraRef.current.pitchDeg,
              panX: cameraRef.current.panX,
              panY: cameraRef.current.panY,
            };
          }
        },
        onPanResponderMove: (_, gestureState) => {
          if (isDraggingDeviceRef.current) {
            // Dragging WSG-01 device strictly along locked wall local coordinates
            const lockedWall = deviceRef.current.wall;
            const dims = dimensionsRef.current;
            const wallLength = lockedWall === 'TOP' || lockedWall === 'BOTTOM' ? dims.width : dims.length;

            // Project wall vector in screen space
            const { projStart, projEnd } = getWallProjectionMetrics(
              dims,
              cameraRef.current,
              layoutWidth,
              effectiveHeight,
              lockedWall
            );

            const dxWall = projEnd.x - projStart.x;
            const dyWall = projEnd.y - projStart.y;
            const wallScreenLengthSq = dxWall * dxWall + dyWall * dyWall;

            let deltaRatio = 0;
            if (wallScreenLengthSq > 20) {
              // Project finger delta (dx, dy) onto the wall's projected vector in 2D screen space
              const dot = gestureState.dx * dxWall + gestureState.dy * dyWall;
              deltaRatio = dot / wallScreenLengthSq;
            } else {
              // Fallback if degenerate perspective
              deltaRatio = gestureState.dx / (layoutWidth * 0.4);
            }

            // Physical WSG-01 device dimension margin (device width ~12cm = ~0.06m half-extent)
            // Clamping margin to allow smooth movement near corners without exiting wall boundary
            const deviceMarginMeters = 0.10;
            const minRatio = Math.max(0.04, deviceMarginMeters / wallLength);
            const maxRatio = Math.min(0.96, 1.0 - (deviceMarginMeters / wallLength));

            let candidateRatio = startOffsetRatioRef.current + deltaRatio;
            candidateRatio = Math.max(minRatio, Math.min(maxRatio, candidateRatio));
            candidateRatio = Math.round(candidateRatio * 100) / 100;

            // Calculate vertical mounting height adjustment from dy (dragging up increases height)
            const heightSensitivity = 0.006;
            const deltaH = -gestureState.dy * heightSensitivity;
            const minH = 0.8;
            const maxH = Math.max(1.8, dims.height - 0.15);
            const nextH = Math.round(Math.max(minH, Math.min(maxH, startHeightRef.current + deltaH)) * 10) / 10;

            // Check if this position collides with the door
            const isOnDoor = BathroomPlacementEngine.isPlacementOnDoor(
              dims,
              doorRef.current,
              { wall: lockedWall, offsetRatio: candidateRatio, mountingHeight: nextH }
            );

            // Check if this position collides with the window
            const isOnWindow = (() => {
              if (windowConfig.wall !== lockedWall) return false;
              const winWidth = windowConfig.width || 0.7;
              const winHeight = windowConfig.height || 0.8;
              const winElev = windowConfig.elevation || 1.4;
              const winPosRatio = windowConfig.positionRatio ?? 0.8;
              const halfWinRatio = (winWidth / wallLength) / 2;

              const isWithinHoriz = Math.abs(candidateRatio - winPosRatio) <= halfWinRatio + 0.04;
              const isWithinVert = nextH >= winElev - 0.1 && nextH <= winElev + winHeight + 0.1;
              return isWithinHoriz && isWithinVert;
            })();

            if (isOnDoor) {
              setDoorWarning('⚠️ Gadget cannot be placed on the door panel! Reposition beside or above.');
            } else if (isOnWindow) {
              setDoorWarning('⚠️ Gadget cannot be mounted inside the window area! Reposition beside.');
            } else {
              setDoorWarning(null);
            }

            // Keep device orientation strictly facing inward into bathroom
            const inwardNormal = Bathroom3DMath.getInwardWallNormal(lockedWall);
            const defaultYaw = Math.round(deviceRef.current.yawAngleDeg || 0);

            onDeviceChangeRef.current?.({
              ...deviceRef.current,
              wall: lockedWall,
              offsetRatio: candidateRatio,
              mountingHeight: nextH,
              yawAngleDeg: defaultYaw,
              pitchAngleDeg: deviceRef.current.pitchAngleDeg ?? -10,
            });
            return;
          }

          // Camera rotation when not dragging the device
          if (cameraRef.current.isTopDown) {
            setCamera((prev) => ({
              ...prev,
              panX: startGestureRef.current.panX + gestureState.dx * 0.25,
              panY: startGestureRef.current.panY + gestureState.dy * 0.25,
            }));
            return;
          }

          const sensitivity = 0.42;
          let nextYaw = (startGestureRef.current.yaw + gestureState.dx * sensitivity) % 360;
          if (nextYaw < 0) nextYaw += 360;

          const nextPitch = Math.max(
            10,
            Math.min(85, startGestureRef.current.pitch - gestureState.dy * (sensitivity * 0.6))
          );

          setCamera((prev) => ({
            ...prev,
            yawDeg: nextYaw,
            pitchDeg: nextPitch,
          }));
        },
        onPanResponderRelease: () => {
          if (isDraggingDeviceRef.current) {
            isDraggingDeviceRef.current = false;
            setIsDraggingDevice(false);
            dragHoverWallRef.current = null;
            setDragHoverWall(null);

            // If released directly on the door panel, nudge to the nearest clear spot beside the door
            const curDev = deviceRef.current;
            if (
              BathroomPlacementEngine.isPlacementOnDoor(
                dimensionsRef.current,
                doorRef.current,
                curDev
              )
            ) {
              const wallLen =
                curDev.wall === 'TOP' || curDev.wall === 'BOTTOM'
                  ? dimensionsRef.current.width
                  : dimensionsRef.current.length;
              const doorW = doorRef.current.width || 0.8;
              const doorPosRatio = doorRef.current.positionRatio ?? 0.5;
              const halfDoorRatio = doorW / wallLen / 2;
              const safeRatio =
                curDev.offsetRatio < doorPosRatio
                  ? Math.max(0.12, Math.round((doorPosRatio - halfDoorRatio - 0.1) * 20) / 20)
                  : Math.min(0.88, Math.round((doorPosRatio + halfDoorRatio + 0.1) * 20) / 20);

              onDeviceChangeRef.current?.({
                ...curDev,
                offsetRatio: safeRatio,
              });
            }

            // Auto-clear door warning banner after 2.5 seconds
            if (doorWarningTimerRef.current) {
              clearTimeout(doorWarningTimerRef.current);
            }
            doorWarningTimerRef.current = setTimeout(() => {
              setDoorWarning(null);
            }, 2500);
          }
        },
      }),
    [layoutWidth, effectiveHeight]
  );

  const handleLayout = (e: LayoutChangeEvent) => {
    const { width } = e.nativeEvent.layout;
    if (width > 0 && Math.abs(width - layoutWidth) > 5) {
      setLayoutWidth(width);
    }
  };

  // Generate and depth-sort 3D polygons (uses smoothly animated dimensions)
  const projectedPolygons = useMemo(() => {
    const polys = Bathroom3DMath.generateBathroomScene(
      animatedDims,
      door,
      device,
      {
        showRadar: radarVisible,
        showFixtures,
        transparentWalls,
        pulsePhase,
        window: windowConfig,
      }
    );

    const projected = polys.map((poly) =>
      Bathroom3DMath.projectPolygon(poly, camera, layoutWidth, effectiveHeight)
    );

    return projected.sort((a, b) => b.avgDepth - a.avgDepth);
  }, [
    animatedDims,
    door,
    windowConfig,
    device,
    camera,
    layoutWidth,
    effectiveHeight,
    radarVisible,
    showFixtures,
    transparentWalls,
    pulsePhase,
  ]);

  const handleZoom = (delta: number) => {
    setCamera((prev) => ({
      ...prev,
      zoom: Math.max(0.6, Math.min(2.5, prev.zoom + delta)),
    }));
  };

  const handleResetCamera = () => {
    setCamera({
      yawDeg: 42,
      pitchDeg: 34,
      zoom: isFitScreen ? 1.25 : 1.0,
      panX: 0,
      panY: 0,
      isTopDown: false,
    });
  };

  const handleToggleTopDown = () => {
    setCamera((prev) => ({
      ...prev,
      isTopDown: !prev.isTopDown,
      zoom: !prev.isTopDown ? 0.95 : 1.0,
      panX: 0,
      panY: 0,
    }));
  };

  const handleToggleFitScreen = () => {
    setIsFitScreen((prev) => {
      const next = !prev;
      setCamera((c) => ({
        ...c,
        zoom: next ? 1.25 : 1.0,
      }));
      return next;
    });
  };

  return (
    <View style={styles.outerContainer}>
      {/* 1. Pure 3D Canvas Viewport - Completely clean with zero button/text overlays */}
      <View
        style={[styles.canvasContainer, { height: effectiveHeight }]}
        onLayout={handleLayout}
        {...panResponder.panHandlers}
      >
        <Svg
          width={layoutWidth}
          height={effectiveHeight}
          viewBox={`0 0 ${layoutWidth} ${effectiveHeight}`}
        >
          <Defs>
            <LinearGradient id="radarBeamGrad" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor="#10B981" stopOpacity="0.45" />
              <Stop offset="100%" stopColor="#10B981" stopOpacity="0.08" />
            </LinearGradient>
            <LinearGradient id="radarCyanGrad" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor="#06B6D4" stopOpacity="0.40" />
              <Stop offset="100%" stopColor="#06B6D4" stopOpacity="0.08" />
            </LinearGradient>
            <LinearGradient id="radarYellowGrad" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor="#F59E0B" stopOpacity="0.35" />
              <Stop offset="100%" stopColor="#F59E0B" stopOpacity="0.06" />
            </LinearGradient>
            <LinearGradient id="radarOrangeGrad" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor="#F97316" stopOpacity="0.35" />
              <Stop offset="100%" stopColor="#F97316" stopOpacity="0.06" />
            </LinearGradient>
            <LinearGradient id="radarSpillGrad" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor="#EF4444" stopOpacity="0.55" />
              <Stop offset="100%" stopColor="#EF4444" stopOpacity="0.10" />
            </LinearGradient>
          </Defs>

          {/* Render 3D Polygons */}
          {projectedPolygons.map((poly) => {
            const pointsStr = poly.points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

            if (poly.points.length === 2) {
              return (
                <Line
                  key={poly.id}
                  x1={poly.points[0].x}
                  y1={poly.points[0].y}
                  x2={poly.points[1].x}
                  y2={poly.points[1].y}
                  stroke={poly.strokeColor || '#94A3B8'}
                  strokeWidth={poly.strokeWidth || 1}
                  opacity={poly.opacity}
                />
              );
            }

            return (
              <Polygon
                key={poly.id}
                points={pointsStr}
                fill={poly.color}
                stroke={poly.strokeColor || 'transparent'}
                strokeWidth={poly.strokeWidth || 0}
                opacity={poly.opacity}
              />
            );
          })}

          {/* Interactive Draggable Handle over WSG-01 */}
          <G x={deviceScreenPos.x} y={deviceScreenPos.y}>
            <Circle
              r={isDraggingDevice ? 26 : 18}
              fill={isDraggingDevice ? 'rgba(56, 189, 248, 0.35)' : 'rgba(16, 185, 129, 0.22)'}
              stroke={isDraggingDevice ? '#38BDF8' : '#10B981'}
              strokeWidth={2}
              strokeDasharray={isDraggingDevice ? '4,3' : undefined}
            />
            <Circle
              r={isDraggingDevice ? 8 : 5.5}
              fill={isDraggingDevice ? '#38BDF8' : '#10B981'}
            />
            <SvgText
              x={0}
              y={-22}
              textAnchor="middle"
              fill={isDraggingDevice ? '#38BDF8' : '#F8FAFC'}
              fontSize={9.5}
              fontWeight="bold"
            >
              {isDraggingDevice
                ? `${formatWallName(dragHoverWall || device.wall)} • ${device.mountingHeight.toFixed(1)}m`
                : `WSG-01 (${device.mountingHeight.toFixed(1)}m)`}
            </SvgText>
          </G>
        </Svg>

        {/* Door Warning Banner (temporary alert when dragged directly over door panel) */}
        {doorWarning && (
          <View style={styles.doorWarningBanner}>
            <AlertTriangle size={15} color="#FFFFFF" />
            <Text style={styles.doorWarningText}>{doorWarning}</Text>
          </View>
        )}

        {/* Live Drag Indicator */}
        {isDraggingDevice && !doorWarning && (
          <View style={styles.dragIndicatorBanner}>
            <Sparkles size={13} color="#38BDF8" />
            <Text style={styles.dragIndicatorText}>
              Moving to {formatWallName(dragHoverWall || device.wall)} Wall • Height: {device.mountingHeight.toFixed(1)}m
            </Text>
          </View>
        )}
      </View>

      {/* 2. Controls Panel - Fully Responsive for Mobile, Tablet & Desktop */}
      <View style={styles.controlsBelowCard}>
        {/* Row A: WSG-01 Wall Selector */}
        {isMobile ? (
          <View style={styles.quickWallSectionMobile}>
            <View style={styles.quickWallHeaderMobile}>
              <View style={styles.quickWallLabelBadge}>
                <Move size={12} color="#38BDF8" />
                <Text style={styles.quickWallLabelText}>WSG-01 Wall:</Text>
              </View>
              <View style={styles.activeWallPill}>
                <View style={styles.activeWallDot} />
                <Text style={styles.activeWallHighlight}>
                  {formatWallName(device.wall)} Wall ({device.mountingHeight.toFixed(1)}m)
                </Text>
              </View>
            </View>

            <View style={[styles.wallButtonsGrid, isSmall ? styles.wallButtonsGrid2x2 : styles.wallButtonsGridRow]}>
              {[
                { id: 'TOP' as DoorWall, label: 'Front' },
                { id: 'BOTTOM' as DoorWall, label: 'Back' },
                { id: 'RIGHT' as DoorWall, label: 'Right' },
                { id: 'LEFT' as DoorWall, label: 'Left' },
              ].map(({ id: w, label }) => {
                const isActive = device.wall === w;
                const isDoorWall = door.wall === w;
                return (
                  <TouchableOpacity
                    key={w}
                    style={[
                      styles.wallButton,
                      isSmall ? styles.wallButtonHalf : styles.wallButtonQuarter,
                      isActive && styles.wallButtonActive,
                    ]}
                    activeOpacity={0.7}
                    pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                    hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                    onPress={() => {
                      setDoorWarning(null);
                      const optimal = BathroomPlacementEngine.getBestPlacementForWall(
                        dimensions,
                        door,
                        w
                      );
                      optimal.mountingHeight = device.mountingHeight;
                      onDeviceChange?.(optimal);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`Move WSG-01 to ${label} Wall`}
                  >
                    <View style={styles.wallButtonContent}>
                      <Text
                        style={[
                          styles.wallButtonText,
                          isActive && styles.wallButtonTextActive,
                        ]}
                        numberOfLines={1}
                      >
                        {label}
                      </Text>
                      {isDoorWall && (
                        <View style={[styles.doorTag, isActive && styles.doorTagActive]}>
                          <Text style={[styles.doorTagText, isActive && styles.doorTagTextActive]}>
                            Door
                          </Text>
                        </View>
                      )}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        ) : (
          <View style={styles.desktopWallRow}>
            <View style={styles.quickWallLabelBadge}>
              <Move size={13} color="#38BDF8" />
              <Text style={styles.quickWallLabelText}>WSG-01 Wall:</Text>
            </View>
            <View style={styles.desktopWallButtons}>
              {[
                { id: 'TOP' as DoorWall, label: 'Front' },
                { id: 'BOTTOM' as DoorWall, label: 'Back' },
                { id: 'RIGHT' as DoorWall, label: 'Right' },
                { id: 'LEFT' as DoorWall, label: 'Left' },
              ].map(({ id: w, label }) => {
                const isActive = device.wall === w;
                const isDoorWall = door.wall === w;
                return (
                  <TouchableOpacity
                    key={w}
                    style={[styles.wallButton, styles.desktopWallButton, isActive && styles.wallButtonActive]}
                    activeOpacity={0.7}
                    pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                    hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                    onPress={() => {
                      setDoorWarning(null);
                      const optimal = BathroomPlacementEngine.getBestPlacementForWall(
                        dimensions,
                        door,
                        w
                      );
                      optimal.mountingHeight = device.mountingHeight;
                      onDeviceChange?.(optimal);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`Move WSG-01 to ${label} Wall`}
                  >
                    <View style={styles.wallButtonContent}>
                      <Text
                        style={[
                          styles.wallButtonText,
                          isActive && styles.wallButtonTextActive,
                        ]}
                        numberOfLines={1}
                      >
                        {label}
                      </Text>
                      {isDoorWall && (
                        <View style={[styles.doorTag, isActive && styles.doorTagActive]}>
                          <Text style={[styles.doorTagText, isActive && styles.doorTagTextActive]}>
                            Door
                          </Text>
                        </View>
                      )}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        )}

        {/* Row B: Horizontal Position & Mounting Height Fine Controls */}
        <View style={styles.finePlacementSection}>
          <View style={styles.finePlacementRow}>
            <Text style={styles.finePlacementLabel}>
              Position along {formatWallName(device.wall)} Wall: {Math.round(device.offsetRatio * 100)}%
            </Text>
            <View style={styles.finePlacementButtonGroup}>
              <TouchableOpacity
                style={styles.finePlacementBtn}
                onPress={() => {
                  const dims = dimensions;
                  const wallLen = device.wall === 'TOP' || device.wall === 'BOTTOM' ? dims.width : dims.length;
                  const minRatio = Math.max(0.04, 0.10 / wallLen);
                  const newRatio = Math.max(minRatio, Math.round((device.offsetRatio - 0.05) * 100) / 100);
                  onDeviceChange?.({ ...device, offsetRatio: newRatio });
                }}
                accessibilityRole="button"
                accessibilityLabel="Nudge device left"
              >
                <Text style={styles.finePlacementBtnText}>◀ Left</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.finePlacementBtn, styles.finePlacementBtnCenter]}
                onPress={() => {
                  onDeviceChange?.({ ...device, offsetRatio: 0.5 });
                }}
                accessibilityRole="button"
                accessibilityLabel="Center device on wall"
              >
                <Text style={styles.finePlacementBtnTextCenter}>Center (50%)</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.finePlacementBtn}
                onPress={() => {
                  const dims = dimensions;
                  const wallLen = device.wall === 'TOP' || device.wall === 'BOTTOM' ? dims.width : dims.length;
                  const maxRatio = Math.min(0.96, 1.0 - (0.10 / wallLen));
                  const newRatio = Math.min(maxRatio, Math.round((device.offsetRatio + 0.05) * 100) / 100);
                  onDeviceChange?.({ ...device, offsetRatio: newRatio });
                }}
                accessibilityRole="button"
                accessibilityLabel="Nudge device right"
              >
                <Text style={styles.finePlacementBtnText}>Right ▶</Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={[styles.finePlacementRow, { marginTop: 6 }]}>
            <Text style={styles.finePlacementLabel}>
              Mounting Height: {device.mountingHeight.toFixed(1)}m from floor
            </Text>
            <View style={styles.finePlacementButtonGroup}>
              <TouchableOpacity
                style={styles.finePlacementBtn}
                onPress={() => {
                  const newHeight = Math.max(0.8, Math.round((device.mountingHeight - 0.1) * 10) / 10);
                  onDeviceChange?.({ ...device, mountingHeight: newHeight });
                }}
                accessibilityRole="button"
                accessibilityLabel="Decrease mounting height"
              >
                <Text style={styles.finePlacementBtnText}>▼ -0.1m</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.finePlacementBtn, styles.finePlacementBtnCenter]}
                onPress={() => {
                  onDeviceChange?.({ ...device, mountingHeight: 1.8 });
                }}
                accessibilityRole="button"
                accessibilityLabel="Set standard 1.8m height"
              >
                <Text style={styles.finePlacementBtnTextCenter}>Standard (1.8m)</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.finePlacementBtn}
                onPress={() => {
                  const maxH = Math.max(1.8, dimensions.height - 0.15);
                  const newHeight = Math.min(maxH, Math.round((device.mountingHeight + 0.1) * 10) / 10);
                  onDeviceChange?.({ ...device, mountingHeight: newHeight });
                }}
                accessibilityRole="button"
                accessibilityLabel="Increase mounting height"
              >
                <Text style={styles.finePlacementBtnText}>▲ +0.1m</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>

        {/* Row C: 3D Toolbar & Camera Actions */}
        {isMobile ? (
          <View style={styles.mobileToolbarContainer}>
            {/* Mobile Tier 1: View Mode Status & Framing */}
            <View style={styles.mobileToolbarTier}>
              <TouchableOpacity
                style={[styles.viewModeButtonMobile, camera.isTopDown && styles.viewModeButtonActive]}
                activeOpacity={0.7}
                pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                onPress={handleToggleTopDown}
                accessibilityRole="button"
                accessibilityLabel="Toggle 3D Perspective or Top-Down View"
              >
                <Compass size={14} color={camera.isTopDown ? '#FFFFFF' : '#0284C7'} />
                <Text style={[styles.viewModeButtonText, camera.isTopDown && styles.viewModeButtonTextActive]}>
                  {camera.isTopDown ? 'Top-Down Plan' : `3D ${Math.round(camera.yawDeg)}°`}
                </Text>
              </TouchableOpacity>

              <View style={styles.mobileTierActions}>
                {/* Fit to Screen Toggle */}
                <TouchableOpacity
                  style={[styles.toolButton, isFitScreen && styles.toolButtonActive]}
                  activeOpacity={0.7}
                  pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={handleToggleFitScreen}
                  accessibilityRole="button"
                  accessibilityLabel="Toggle Canvas Fit Screen"
                >
                  {isFitScreen ? (
                    <Minimize2 size={16} color="#FFFFFF" />
                  ) : (
                    <Maximize2 size={16} color="#94A3B8" />
                  )}
                </TouchableOpacity>

                {/* Eye: Toggle Top-Down View */}
                <TouchableOpacity
                  style={[styles.toolButton, camera.isTopDown && styles.toolButtonActive]}
                  activeOpacity={0.7}
                  pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={handleToggleTopDown}
                  accessibilityRole="button"
                  accessibilityLabel="Toggle Top-Down View"
                >
                  <Eye size={16} color={camera.isTopDown ? '#FFFFFF' : '#94A3B8'} />
                </TouchableOpacity>

                {/* Reset Camera */}
                <TouchableOpacity
                  style={styles.toolButton}
                  activeOpacity={0.7}
                  pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={handleResetCamera}
                  accessibilityRole="button"
                  accessibilityLabel="Reset 3D Camera"
                >
                  <RotateCcw size={16} color="#94A3B8" />
                </TouchableOpacity>
              </View>
            </View>

            {/* Mobile Tier 2: Feature Toggles & Zoom Controls */}
            <View style={styles.mobileToolbarTier}>
              <View style={styles.mobileFeatureGroup}>
                {/* Radar Field of View Toggle */}
                <TouchableOpacity
                  style={[
                    styles.toolButton,
                    radarVisible && styles.toolButtonRadarActive,
                  ]}
                  activeOpacity={0.7}
                  pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={() => setRadarVisible((v) => !v)}
                  accessibilityRole="button"
                  accessibilityLabel="Toggle Radar Field of View"
                >
                  <Radio size={16} color={radarVisible ? '#FFFFFF' : '#94A3B8'} />
                </TouchableOpacity>

                {/* Cutaway Transparent Walls Toggle */}
                <TouchableOpacity
                  style={[
                    styles.toolButton,
                    transparentWalls && styles.toolButtonActive,
                  ]}
                  activeOpacity={0.7}
                  pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={() => setTransparentWalls((v) => !v)}
                  accessibilityRole="button"
                  accessibilityLabel="Toggle Cutaway Walls"
                >
                  <Layers size={16} color={transparentWalls ? '#FFFFFF' : '#94A3B8'} />
                </TouchableOpacity>

                {/* Door Simulation Toggle */}
                {onDoorToggle && (
                  <TouchableOpacity
                    style={[
                      styles.toolButton,
                      door.isOpen && styles.toolButtonDoorActive,
                    ]}
                    activeOpacity={0.7}
                    pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                    hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                    onPress={onDoorToggle}
                    accessibilityRole="button"
                    accessibilityLabel="Open or Close Door Simulation"
                  >
                    {door.isOpen ? (
                      <DoorOpen size={16} color="#FFFFFF" />
                    ) : (
                      <DoorClosed size={16} color="#94A3B8" />
                    )}
                  </TouchableOpacity>
                )}
              </View>

              {/* Zoom Controls */}
              <View style={styles.zoomButtonGroup}>
                <TouchableOpacity
                  style={styles.zoomButton}
                  activeOpacity={0.7}
                  pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={() => handleZoom(0.2)}
                  accessibilityRole="button"
                  accessibilityLabel="Zoom In"
                >
                  <ZoomIn size={15} color="#94A3B8" />
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.zoomButton}
                  activeOpacity={0.7}
                  pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={() => handleZoom(-0.2)}
                  accessibilityRole="button"
                  accessibilityLabel="Zoom Out"
                >
                  <ZoomOut size={15} color="#94A3B8" />
                </TouchableOpacity>
              </View>
            </View>
          </View>
        ) : (
          <View style={styles.desktopToolbarRow}>
            {/* Angle / View Mode Toggle Pill */}
            <TouchableOpacity
              style={[styles.viewModeButton, camera.isTopDown && styles.viewModeButtonActive]}
              activeOpacity={0.7}
              pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
              onPress={handleToggleTopDown}
              accessibilityRole="button"
              accessibilityLabel="Toggle 3D Perspective or Top-Down View"
            >
              <Compass size={14} color={camera.isTopDown ? '#FFFFFF' : '#0284C7'} />
              <Text style={[styles.viewModeButtonText, camera.isTopDown && styles.viewModeButtonTextActive]}>
                {camera.isTopDown ? 'Top-Down Plan' : `3D Angle ${Math.round(camera.yawDeg)}°`}
              </Text>
            </TouchableOpacity>

            {/* Desktop Action Buttons Group */}
            <View style={styles.actionButtonsCluster}>
              {/* Fit to Screen Toggle */}
              <TouchableOpacity
                style={[
                  styles.toolButton,
                  isFitScreen && styles.toolButtonActive,
                ]}
                activeOpacity={0.7}
                pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                onPress={handleToggleFitScreen}
                accessibilityRole="button"
                accessibilityLabel="Toggle Canvas Fit Screen"
              >
                {isFitScreen ? (
                  <Minimize2 size={16} color="#FFFFFF" />
                ) : (
                  <Maximize2 size={16} color="#94A3B8" />
                )}
              </TouchableOpacity>

              {/* Eye: Toggle Top-Down View */}
              <TouchableOpacity
                style={[
                  styles.toolButton,
                  camera.isTopDown && styles.toolButtonActive,
                ]}
                activeOpacity={0.7}
                pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                onPress={handleToggleTopDown}
                accessibilityRole="button"
                accessibilityLabel="Toggle Top-Down View"
              >
                <Eye size={16} color={camera.isTopDown ? '#FFFFFF' : '#94A3B8'} />
              </TouchableOpacity>

              {/* Cutaway Transparent Walls Toggle */}
              <TouchableOpacity
                style={[
                  styles.toolButton,
                  transparentWalls && styles.toolButtonActive,
                ]}
                activeOpacity={0.7}
                pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                onPress={() => setTransparentWalls((v) => !v)}
                accessibilityRole="button"
                accessibilityLabel="Toggle Cutaway Walls"
              >
                <Layers size={16} color={transparentWalls ? '#FFFFFF' : '#94A3B8'} />
              </TouchableOpacity>

              {/* Radar Field of View Toggle */}
              <TouchableOpacity
                style={[
                  styles.toolButton,
                  radarVisible && styles.toolButtonRadarActive,
                ]}
                activeOpacity={0.7}
                pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                onPress={() => setRadarVisible((v) => !v)}
                accessibilityRole="button"
                accessibilityLabel="Toggle Radar Field of View"
              >
                <Radio size={16} color={radarVisible ? '#FFFFFF' : '#94A3B8'} />
              </TouchableOpacity>

              {/* Door Simulation Toggle */}
              {onDoorToggle && (
                <TouchableOpacity
                  style={[
                    styles.toolButton,
                    door.isOpen && styles.toolButtonDoorActive,
                  ]}
                  activeOpacity={0.7}
                  pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={onDoorToggle}
                  accessibilityRole="button"
                  accessibilityLabel="Open or Close Door Simulation"
                >
                  {door.isOpen ? (
                    <DoorOpen size={16} color="#FFFFFF" />
                  ) : (
                    <DoorClosed size={16} color="#94A3B8" />
                  )}
                </TouchableOpacity>
              )}

              {/* Reset Camera to Default Isometric View */}
              <TouchableOpacity
                style={styles.toolButton}
                activeOpacity={0.7}
                pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                onPress={handleResetCamera}
                accessibilityRole="button"
                accessibilityLabel="Reset 3D Camera"
              >
                <RotateCcw size={16} color="#94A3B8" />
              </TouchableOpacity>

              {/* Zoom Controls */}
              <View style={styles.zoomButtonGroup}>
                <TouchableOpacity
                  style={styles.zoomButton}
                  activeOpacity={0.7}
                  pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={() => handleZoom(0.2)}
                  accessibilityRole="button"
                  accessibilityLabel="Zoom In"
                >
                  <ZoomIn size={15} color="#94A3B8" />
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.zoomButton}
                  activeOpacity={0.7}
                  pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  onPress={() => handleZoom(-0.2)}
                  accessibilityRole="button"
                  accessibilityLabel="Zoom Out"
                >
                  <ZoomOut size={15} color="#94A3B8" />
                </TouchableOpacity>
              </View>
            </View>
          </View>
        )}

        {/* Row C: Gesture Hint & Volumetric Radar Legend */}
        <View style={[styles.legendBarBelow, isMobile && styles.legendBarBelowMobile]}>
          <Text style={styles.gestureHintText}>
            {camera.isTopDown
              ? 'Drag WSG-01 to reposition • Drag room to pan'
              : 'Drag WSG-01 to reposition • Drag room to rotate 360°'}
          </Text>

          {radarVisible && (
            <RadarVolumetricLegend compact={isMobile} showBleed={true} />
          )}
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  outerContainer: {
    width: '100%',
    backgroundColor: '#0F172A',
    borderRadius: borderRadius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#334155',
  },
  canvasContainer: {
    backgroundColor: '#0B1120', // Clean dark viewport for high-contrast 3D rendering
    overflow: 'hidden',
    position: 'relative',
    ...(Platform.OS === 'web'
      ? ({
          cursor: 'grab',
          userSelect: 'none',
          touchAction: 'none',
        } as any)
      : null),
  },
  doorWarningBanner: {
    position: 'absolute',
    top: 14,
    left: 14,
    right: 14,
    backgroundColor: 'rgba(220, 38, 38, 0.95)',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 5,
    zIndex: 25,
  },
  doorWarningText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
    flex: 1,
  },
  dragIndicatorBanner: {
    position: 'absolute',
    top: 14,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(2, 132, 199, 0.92)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    zIndex: 15,
    ...shadows.md,
  },
  dragIndicatorText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  // Controls card cleanly docked BELOW the 3D canvas
  controlsBelowCard: {
    backgroundColor: '#0F172A',
    borderTopWidth: 1,
    borderTopColor: '#334155',
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 12,
    zIndex: 20,
    elevation: 3,
  },
  // Desktop single-row wall layout
  desktopWallRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  desktopWallButtons: {
    flex: 1,
    flexDirection: 'row',
    gap: 8,
  },
  desktopWallButton: {
    flex: 1,
  },
  // Mobile two-row wall layout
  quickWallSectionMobile: {
    gap: 8,
  },
  quickWallHeaderMobile: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  quickWallLabelBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(2, 132, 199, 0.12)',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: 'rgba(2, 132, 199, 0.25)',
  },
  quickWallLabelText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#38BDF8',
    letterSpacing: 0.2,
  },
  activeWallPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  activeWallDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#38BDF8',
  },
  activeWallHighlight: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#94A3B8',
  },
  wallButtonsGrid: {
    gap: 8,
  },
  wallButtonsGridRow: {
    flexDirection: 'row',
    gap: 8,
  },
  wallButtonsGrid2x2: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  wallButton: {
    minHeight: 42,
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderRadius: 8,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
    justifyContent: 'center',
    ...shadows.sm,
    ...(Platform.OS === 'web'
      ? ({
          cursor: 'pointer',
          userSelect: 'none',
          touchAction: 'manipulation',
        } as any)
      : null),
  },
  wallButtonQuarter: {
    flex: 1,
  },
  wallButtonHalf: {
    flexBasis: '48%',
    flexGrow: 1,
  },
  wallButtonActive: {
    backgroundColor: '#0284C7',
    borderColor: '#38BDF8',
    borderWidth: 1.5,
  },
  wallButtonContent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  wallButtonText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#E2E8F0',
  },
  wallButtonTextActive: {
    color: '#FFFFFF',
    fontWeight: '800',
  },
  doorTag: {
    backgroundColor: 'rgba(245, 158, 11, 0.18)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.35)',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  doorTagActive: {
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    borderColor: 'rgba(255, 255, 255, 0.45)',
  },
  doorTagText: {
    fontSize: 9.5,
    fontWeight: '700',
    color: '#F59E0B',
  },
  doorTagTextActive: {
    color: '#FFFFFF',
  },
  // Desktop toolbar
  desktopToolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  // Mobile multi-tier toolbar
  mobileToolbarContainer: {
    gap: 8,
  },
  mobileToolbarTier: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  viewModeButtonMobile: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    minHeight: 38,
    ...(Platform.OS === 'web'
      ? ({
          cursor: 'pointer',
          userSelect: 'none',
          touchAction: 'manipulation',
        } as any)
      : null),
  },
  mobileTierActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  mobileFeatureGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  viewModeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    minHeight: 38,
    ...(Platform.OS === 'web'
      ? ({
          cursor: 'pointer',
          userSelect: 'none',
          touchAction: 'manipulation',
        } as any)
      : null),
  },
  viewModeButtonActive: {
    backgroundColor: '#0284C7',
    borderColor: '#38BDF8',
  },
  viewModeButtonText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#F8FAFC',
  },
  viewModeButtonTextActive: {
    color: '#FFFFFF',
  },
  actionButtonsCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  toolButton: {
    width: 38,
    height: 38,
    borderRadius: 8,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
    justifyContent: 'center',
    ...shadows.sm,
    ...(Platform.OS === 'web'
      ? ({
          cursor: 'pointer',
          userSelect: 'none',
          touchAction: 'manipulation',
        } as any)
      : null),
  },
  toolButtonActive: {
    backgroundColor: '#0284C7',
    borderColor: '#38BDF8',
  },
  toolButtonRadarActive: {
    backgroundColor: '#10B981',
    borderColor: '#34D399',
  },
  toolButtonDoorActive: {
    backgroundColor: '#EF4444',
    borderColor: '#F87171',
  },
  zoomButtonGroup: {
    flexDirection: 'row',
    backgroundColor: '#1E293B',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#334155',
    overflow: 'hidden',
  },
  zoomButton: {
    width: 34,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    ...(Platform.OS === 'web'
      ? ({
          cursor: 'pointer',
          userSelect: 'none',
          touchAction: 'manipulation',
        } as any)
      : null),
  },
  legendBarBelow: {
    borderTopWidth: 1,
    borderTopColor: '#334155',
    paddingTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  legendBarBelowMobile: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 6,
  },
  gestureHintText: {
    fontSize: 10.5,
    color: '#94A3B8',
  },
  legendItemsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  legendDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  legendText: {
    fontSize: 9.5,
    fontWeight: '600',
    color: '#E2E8F0',
  },
  // Fine placement adjustment styling
  finePlacementSection: {
    backgroundColor: '#1E293B',
    borderRadius: borderRadius.md,
    padding: 8,
    borderWidth: 1,
    borderColor: '#334155',
  },
  finePlacementRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  finePlacementLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#CBD5E1',
  },
  finePlacementButtonGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  finePlacementBtn: {
    backgroundColor: '#334155',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: borderRadius.sm,
    borderWidth: 1,
    borderColor: '#475569',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 28,
    ...(Platform.OS === 'web'
      ? ({
          cursor: 'pointer',
          userSelect: 'none',
        } as any)
      : null),
  },
  finePlacementBtnCenter: {
    backgroundColor: 'rgba(56, 189, 248, 0.15)',
    borderColor: 'rgba(56, 189, 248, 0.35)',
  },
  finePlacementBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#E2E8F0',
  },
  finePlacementBtnTextCenter: {
    fontSize: 11,
    fontWeight: '700',
    color: '#38BDF8',
  },
});
