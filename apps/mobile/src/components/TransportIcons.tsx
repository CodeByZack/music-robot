import Svg, { Path, Rect } from 'react-native-svg';

/** 传输键：纯填充、无描边（与 Web 的 transport-icons 同一组几何）。 */
export function PlayGlyph({ size = 24, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill={color}>
      <Path d="M5 3.5v9L13 8z" />
    </Svg>
  );
}

export function PauseGlyph({ size = 24, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill={color}>
      <Path d="M5 3.5h2.4v9H5zM8.6 3.5H11v9H8.6z" />
    </Svg>
  );
}

export function PrevGlyph({ size = 24, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill={color}>
      <Path d="M12.5 4v8l-6-4z" />
      <Path d="M3.5 4h1.2v8H3.5z" />
    </Svg>
  );
}

export function NextGlyph({ size = 24, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill={color}>
      <Path d="M3.5 4v8l6-4z" />
      <Path d="M11.3 4h1.2v8h-1.2z" />
    </Svg>
  );
}
