'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { useReducedMotion } from 'framer-motion';
import * as THREE from 'three';
import { holoVertex, holoFragment } from '@/shaders/holographicFresnel';

function HoloMesh({ reducedMotion }: { reducedMotion: boolean }) {
  const meshRef = useRef<THREE.Mesh>(null);
  const uniforms = useMemo(() => ({ uTime: { value: 0 } }), []);

  useFrame((state, delta) => {
    if (reducedMotion) return;
    uniforms.uTime.value += delta;
    if (meshRef.current) {
      // Subtle cursor-reactive tilt + idle holographic float
      const targetX = state.pointer.y * 0.22;
      const targetZ = -state.pointer.x * 0.22;
      meshRef.current.rotation.y += delta * 0.25;
      meshRef.current.rotation.x = THREE.MathUtils.lerp(meshRef.current.rotation.x, targetX, 0.08);
      meshRef.current.rotation.z = THREE.MathUtils.lerp(meshRef.current.rotation.z, targetZ, 0.08);
      meshRef.current.position.y = Math.sin(state.clock.elapsedTime * 1.5) * 0.12;
    }
  });

  return (
    <mesh ref={meshRef}>
      <icosahedronGeometry args={[1.4, 4]} />
      <shaderMaterial
        vertexShader={holoVertex}
        fragmentShader={holoFragment}
        uniforms={uniforms}
        transparent
        depthWrite={false}
      />
    </mesh>
  );
}

function HolographicVectorFallback() {
  return (
    <div
      className="flex h-full w-full items-center justify-center"
      aria-label="RAMPRS Holographic Vector Core"
    >
      <svg
        viewBox="0 0 260 260"
        className="h-64 w-64 drop-shadow-[0_0_24px_rgba(242,115,25,0.28)]"
        fill="none"
      >
        <defs>
          <linearGradient id="holoGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#0dbfef" />
            <stop offset="100%" stopColor="#f27319" />
          </linearGradient>
        </defs>
        <polygon
          points="130,22 224,76 224,184 130,238 36,184 36,76"
          stroke="url(#holoGrad)"
          strokeWidth="1.5"
          strokeOpacity="0.9"
        />
        <polygon
          points="130,48 202,90 202,170 130,212 58,170 58,90"
          stroke="url(#holoGrad)"
          strokeWidth="1"
          strokeOpacity="0.45"
        />
        <line x1="130" y1="22" x2="130" y2="238" stroke="url(#holoGrad)" strokeOpacity="0.25" />
        <line x1="36" y1="76" x2="224" y2="184" stroke="url(#holoGrad)" strokeOpacity="0.25" />
        <line x1="224" y1="76" x2="36" y2="184" stroke="url(#holoGrad)" strokeOpacity="0.25" />
        <circle cx="130" cy="130" r="14" stroke="#f27319" strokeWidth="1.5" />
      </svg>
    </div>
  );
}

export function HolographicHero() {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [webglReady, setWebglReady] = useState<boolean>(true);
  const [dprRange, setDprRange] = useState<[number, number]>([1, 2]);

  useEffect(() => {
    try {
      const canvas = document.createElement('canvas');
      const gl2 = canvas.getContext('webgl2');
      if (!gl2) {
        setWebglReady(false);
        return;
      }
      // Reduce DPR cap on low-power mobile viewports per Blueprint 3.1
      if (window.innerWidth < 768 || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4)) {
        setDprRange([1, 1.5]);
      }
    } catch {
      setWebglReady(false);
    }
  }, []);

  if (!webglReady) {
    return <HolographicVectorFallback />;
  }

  return (
    <div className="relative h-full w-full min-h-[340px]">
      <Canvas
        dpr={dprRange}
        camera={{ position: [0, 0, 4.2], fov: 45 }}
        gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      >
        <HoloMesh reducedMotion={prefersReducedMotion} />
      </Canvas>
    </div>
  );
}
