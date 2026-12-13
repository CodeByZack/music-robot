import { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { Cover } from '@/components/Cover';
import { Tonearm } from '@/components/Tonearm';
import { useTheme } from '@/lib/theme-mode';

/**
 * A 方向封面页的“黑胶”形态：整张唱片随播放旋转，唱臂固定。
 * 只做视觉，不参与播放控制。
 */
export function VinylCover({
  songId,
  size,
  playing,
}: {
  songId: number;
  size: number;
  playing: boolean;
}) {
  const { scheme } = useTheme();
  const light = scheme === 'light';
  const rotation = useRef(new Animated.Value(0)).current;
  const disc = size * 0.94;
  const label = size * 0.62;
  const ring = (n: number) => disc - n * 2;

  useEffect(() => {
    rotation.setValue(0);
  }, [rotation, songId]);

  useEffect(() => {
    if (!playing) {
      rotation.stopAnimation();
      return;
    }
    const loop = Animated.loop(
      Animated.timing(rotation, {
        toValue: 1,
        duration: 16000,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [playing, rotation]);

  const rotate = rotation.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  return (
    <View style={[styles.wrap, { width: size, height: size }]}>
      <View
        pointerEvents="none"
        style={[
          styles.discHalo,
          {
            width: disc,
            height: disc,
            borderRadius: disc / 2,
            left: (size - disc) / 2,
            top: (size - disc) / 2,
          },
        ]}
      />
      <Animated.View
        renderToHardwareTextureAndroid
        style={[
          styles.disc,
          {
            width: disc,
            height: disc,
            borderRadius: disc / 2,
            transform: [{ rotate }],
          },
        ]}
      >
        <View style={[styles.ring, { width: ring(18), height: ring(18), borderRadius: ring(18) / 2 }]} />
        <View style={[styles.ring, { width: ring(42), height: ring(42), borderRadius: ring(42) / 2 }]} />
        <View style={[styles.ring, { width: ring(66), height: ring(66), borderRadius: ring(66) / 2 }]} />
      </Animated.View>

      <View style={styles.labelCenter} pointerEvents="box-none">
        <View style={{ width: label, height: label, borderRadius: label / 2, overflow: 'hidden' }}>
          <Animated.View style={{ width: label, height: label, transform: [{ rotate }] }}>
            <Cover id={songId} size={label} borderRadius={label / 2} label="" cache />
          </Animated.View>
        </View>
      </View>
      <View
        style={[
          styles.hole,
          { left: size / 2 - 6, top: size / 2 - 6, position: 'absolute' },
        ]}
      />
      <Tonearm size={size} light={light} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center' },
  labelCenter: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  disc: {
    backgroundColor: '#111',
    alignItems: 'center',
    justifyContent: 'center',
  },
  discHalo: {
    position: 'absolute',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    shadowColor: '#000',
    shadowOpacity: 0.65,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: 18 },
    elevation: 16,
  },
  ring: { position: 'absolute', borderWidth: 1, borderColor: 'rgba(255,255,255,0.055)' },
  label: { overflow: 'hidden', backgroundColor: '#181818' },
  hole: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#0a0a0a',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.7)',
  },
});
