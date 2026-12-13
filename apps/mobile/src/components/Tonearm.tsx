import Svg, { Circle, G, Line, Rect } from 'react-native-svg';

/**
 * 唱臂 SVG 来自开源项目 subwave（MIT License, Parminder Klair）：
 * web/components/skins/platter/PlatterSkin.tsx
 * https://github.com/perminder-klair/subwave
 *
 * 只取了它的唱臂线条/配重/唱头几何，没有自己重画。
 */
export function Tonearm({ size, light = false }: { size: number; light?: boolean }) {
  const outline = light ? '#2a241e' : '#050505';
  const core = light ? '#8d8981' : '#d8d3c7';
  const metal = light ? '#3a342d' : '#242424';
  const pivot = light ? '#b8b1a5' : '#cfc9bb';
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      pointerEvents="none"
      style={{ position: 'absolute', top: -size * 0.14, left: 0 }}
    >
      {/* 复用 subwave 的几何，只整体旋转/缩放/平移到参考图的顶部中央支点。 */}
      <G transform="translate(50 0) rotate(-111) scale(0.7) translate(-84 -15)">
      {/* arm tube: dark outline + light metal core */}
      <Line x1={84} y1={15} x2={30} y2={33} stroke={outline} strokeWidth={4.0} strokeLinecap="round" />
      <Line x1={84} y1={15} x2={30} y2={33} stroke={core} strokeWidth={2.0} strokeLinecap="round" />
      {/* counterweight past the pivot */}
      <Rect x={85.5} y={11} width={11} height={6} rx={1} fill={metal} stroke={outline} strokeWidth={1.1} />
      {/* pivot mount */}
      <Circle cx={84} cy={15} r={5.0} fill={pivot} stroke={outline} strokeWidth={0.9} />
      <Circle cx={84} cy={15} r={1.8} fill={outline} />
      {/* headshell + cartridge */}
      <Rect
        x={26}
        y={30}
        width={10}
        height={6.8}
        rx={0.8}
        fill={metal}
        stroke={outline}
        strokeWidth={1.0}
        transform="rotate(18 30 32.7)"
      />
      {/* stylus */}
      </G>
    </Svg>
  );
}
