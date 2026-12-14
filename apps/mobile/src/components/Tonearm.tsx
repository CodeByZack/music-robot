import Svg, { Circle, Line, Rect } from 'react-native-svg';

/**
 * 原创唱臂：顶部配重与支点、细直臂杆、末端唱头和唱针。
 * 几何全部在这个组件里自绘，不依赖外部图形。
 */
export function Tonearm({ size, light = false }: { size: number; light?: boolean }) {
  const outline = light ? '#2f2922' : '#050505';
  const armCore = light ? '#9d978d' : '#d8d3c7';
  const weight = light ? '#3d3730' : '#262626';
  const pivot = light ? '#bbb4a8' : '#d0cabd';
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      pointerEvents="none"
      style={{ position: 'absolute', top: -size * 0.02, left: 0 }}
    >
      {/* counterweight, short tail and pivot housing at the top centre */}
      <Rect x={45.5} y={0.8} width={9} height={7} rx={3.5} fill={weight} stroke={outline} strokeWidth={1} />
      <Line x1={50} y1={7} x2={50} y2={11} stroke={outline} strokeWidth={3.2} />

      {/* straight tube from the pivot to the headshell */}
      <Line x1={50} y1={11} x2={85} y2={56} stroke={outline} strokeWidth={5} strokeLinecap="round" />
      <Line x1={50} y1={11} x2={85} y2={56} stroke={armCore} strokeWidth={1.7} strokeLinecap="round" />
      <Circle cx={50} cy={11} r={5} fill={pivot} stroke={outline} strokeWidth={0.9} />
      <Circle cx={50} cy={11} r={1.7} fill={outline} />

      {/* headshell aligned with the tube, with a small stylus below it */}
      <Rect
        x={80}
        y={51}
        width={9}
        height={17}
        rx={2}
        fill={weight}
        stroke={outline}
        strokeWidth={1}
        transform="rotate(-38 84.5 59.5)"
      />
      <Line x1={87.5} y1={65} x2={91} y2={71} stroke={armCore} strokeWidth={1.8} strokeLinecap="round" />
      <Circle cx={91} cy={71} r={1.25} fill={pivot} stroke={outline} strokeWidth={0.5} />
    </Svg>
  );
}
