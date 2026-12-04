export const holoVertex = `
varying vec3 vNormal;
varying vec3 vViewPosition;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vViewPosition = -mvPos.xyz;
  gl_Position = projectionMatrix * mvPos;
}
`;

export const holoFragment = `
uniform float uTime;
varying vec3 vNormal;
varying vec3 vViewPosition;
void main() {
  vec3 viewDir = normalize(vViewPosition);
  float fresnel = pow(1.0 - abs(dot(vNormal, viewDir)), 2.5);
  float scanline = sin(vViewPosition.y * 40.0 - uTime * 3.0) * 0.15 + 0.85;
  vec3 color = mix(vec3(0.05, 0.75, 0.95), vec3(0.95, 0.45, 0.1), fresnel);
  gl_FragColor = vec4(color * scanline, fresnel * 0.85 + 0.15);
}
`;
