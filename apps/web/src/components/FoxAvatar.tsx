'use client';

import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Send, X, Sparkles, ShieldAlert } from 'lucide-react';
import type { AvatarState, FoxSseEvent } from '@ramprs/shared';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

const TAIL_ANGLES = [-52, -39, -26, -13, 0, 13, 26, 39, 52];

export function FoxAvatar() {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [isOpen, setIsOpen] = useState(false);
  const [avatarState, setAvatarState] = useState<AvatarState>('idle');
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: 'assistant',
      content:
        'Kurama online. Ask about RAMPRS silhouettes, sizing, order tracking, or say "show me the 3D hero".',
    },
  ]);
  const [isBlinking, setIsBlinking] = useState(false);
  const [eyeOffset, setEyeOffset] = useState({ x: 0, y: 0 });
  const [demoPointer, setDemoPointer] = useState<{ x: number; y: number } | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

  // Periodic eye blink every 3–5 seconds
  useEffect(() => {
    if (prefersReducedMotion) return;
    const interval = setInterval(() => {
      setIsBlinking(true);
      setTimeout(() => setIsBlinking(false), 140);
    }, 3800);
    return () => clearInterval(interval);
  }, [prefersReducedMotion]);

  // Subtle cursor eye-tracking
  useEffect(() => {
    if (prefersReducedMotion) return;
    const onMove = (e: MouseEvent) => {
      const nx = (e.clientX / window.innerWidth - 0.5) * 3.2;
      const ny = (e.clientY / window.innerHeight - 0.5) * 2.4;
      setEyeOffset({ x: nx, y: ny });
    };
    window.addEventListener('mousemove', onMove, { passive: true });
    return () => window.removeEventListener('mousemove', onMove);
  }, [prefersReducedMotion]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isOpen]);

  // Highlight DOM element during 'demonstrating' state
  function triggerDomDemonstration(selector: string) {
    const el = document.querySelector(selector);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setDemoPointer({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => setDemoPointer(null), 4000);
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed) return;

    const nextHistory = [...messages, { role: 'user' as const, content: trimmed }];
    setMessages([...nextHistory, { role: 'assistant', content: '' }]);
    setInput('');
    setAvatarState('thinking');

    try {
      const res = await fetch(`${apiUrl}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          message: trimmed,
          current_path: typeof window !== 'undefined' ? window.location.pathname : '/',
          history: nextHistory.slice(-10),
        }),
      });

      if (!res.body) throw new Error('No SSE stream');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() || '';

        for (const rawEvent of events) {
          const line = rawEvent.trim();
          if (!line.startsWith('data:')) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;
          const evt = JSON.parse(jsonStr) as FoxSseEvent;

          setAvatarState(evt.avatarState);
          if (evt.targetSelector) {
            triggerDomDemonstration(evt.targetSelector);
          }
          if (evt.token) {
            setMessages((prev) => {
              const updated = [...prev];
              const last = updated[updated.length - 1];
              if (last && last.role === 'assistant') {
                updated[updated.length - 1] = {
                  ...last,
                  content: last.content + evt.token,
                };
              }
              return updated;
            });
          }
        }
      }
    } catch {
      setAvatarState('alert');
      setMessages((prev) => {
        const updated = [...prev];
        updated[updated.length - 1] = {
          role: 'assistant',
          content: 'Connection interrupted. Please ensure the RAMPRS API is running.',
        };
        return updated;
      });
      setTimeout(() => setAvatarState('idle'), 2000);
    }
  }

  const headTilt = avatarState === 'listening' ? -8 : avatarState === 'demonstrating' ? 6 : 0;
  const isAlert = avatarState === 'alert';

  return (
    <>
      {/* Spotlight indicator when Kurama demonstrates a DOM feature */}
      <AnimatePresence>
        {demoPointer && (
          <motion.div
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.6 }}
            style={{ left: demoPointer.x - 24, top: demoPointer.y - 24 }}
            className="pointer-events-none fixed z-[9990] h-12 w-12 rounded-full border-2 border-[#f27319] bg-[#f27319]/20 shadow-[0_0_24px_rgba(242,115,25,0.65)]"
          />
        )}
      </AnimatePresence>

      <div className="fixed bottom-5 right-5 z-50 flex flex-col items-end gap-3">
        {/* Chat Drawer */}
        <AnimatePresence>
          {isOpen && (
            <motion.div
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 220, damping: 26 }}
              className="w-[340px] sm:w-[380px] border border-zinc-800 bg-zinc-950/95 text-white shadow-2xl backdrop-blur-xl"
            >
              <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      isAlert ? 'bg-red-500 animate-ping' : 'bg-[#f27319]'
                    }`}
                  />
                  <span className="text-[11px] font-bold uppercase tracking-[0.2em]">
                    Kurama AI • {avatarState}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    setAvatarState('idle');
                  }}
                  aria-label="Close AI Assistant"
                  className="text-zinc-400 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="h-72 overflow-y-auto p-4 space-y-3 text-xs">
                {messages.map((m, idx) => (
                  <div
                    key={idx}
                    className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[85%] px-3 py-2 leading-relaxed ${
                        m.role === 'user'
                          ? 'bg-[#f27319] text-zinc-950 font-medium'
                          : 'border border-zinc-800 bg-zinc-900 text-zinc-200'
                      }`}
                    >
                      {m.content || (
                        <span className="inline-flex items-center gap-1 text-zinc-400">
                          <Sparkles className="h-3 w-3 text-[#f27319]" /> Thinking...
                        </span>
                      )}
                    </div>
                  </div>
                ))}
                <div ref={chatEndRef} />
              </div>

              <form onSubmit={handleSend} className="flex border-t border-zinc-800">
                <input
                  type="text"
                  value={input}
                  onFocus={() => setAvatarState('listening')}
                  onBlur={() => avatarState === 'listening' && setAvatarState('idle')}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Ask about sizing, drops, 2FA..."
                  className="flex-1 bg-transparent px-4 py-3 text-xs text-white placeholder-zinc-500 focus:outline-none"
                />
                <button
                  type="submit"
                  aria-label="Send message"
                  className="px-4 text-[#f27319] hover:bg-zinc-900 transition-colors"
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Interactive Nine-Tailed Orange Fox Avatar Button */}
        <motion.button
          type="button"
          onClick={() => {
            const next = !isOpen;
            setIsOpen(next);
            setAvatarState(next ? 'listening' : 'idle');
          }}
          aria-label="Toggle Kurama Nine-Tailed Fox AI Assistant"
          whileHover={prefersReducedMotion ? undefined : { scale: 1.05 }}
          whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
          animate={
            prefersReducedMotion
              ? undefined
              : {
                  y: avatarState === 'speaking' ? [0, -5, 0] : [0, -3, 0],
                }
          }
          transition={{
            repeat: Infinity,
            duration: avatarState === 'speaking' ? 0.45 : 2.8,
            ease: 'easeInOut',
          }}
          className={`relative flex h-20 w-24 items-center justify-center rounded-2xl border bg-zinc-950/90 backdrop-blur-md shadow-2xl ${
            isAlert
              ? 'border-red-500 shadow-[0_0_24px_rgba(239,68,68,0.5)]'
              : avatarState === 'thinking'
                ? 'border-[#f27319] shadow-[0_0_24px_rgba(242,115,25,0.45)]'
                : 'border-zinc-800 hover:border-[#f27319]/60'
          }`}
        >
          <svg viewBox="0 0 120 100" className="h-18 w-22 overflow-visible">
            {/* 9 Independently Animated Tails Fanning Behind Body */}
            <g transform="translate(60, 74)">
              {TAIL_ANGLES.map((baseAngle, idx) => (
                <motion.path
                  key={idx}
                  d="M 0 0 C -8 -22, -4 -42, 0 -50 C 4 -42, 8 -22, 0 0 Z"
                  fill="#f27319"
                  stroke="#09090b"
                  strokeWidth="1"
                  style={{ originX: '0px', originY: '0px' }}
                  animate={
                    prefersReducedMotion
                      ? { rotate: baseAngle }
                      : {
                          rotate:
                            avatarState === 'thinking'
                              ? [baseAngle - 12, baseAngle + 12, baseAngle - 12]
                              : avatarState === 'speaking'
                                ? [baseAngle - 8, baseAngle + 8, baseAngle - 8]
                                : [baseAngle - 4, baseAngle + 4, baseAngle - 4],
                        }
                  }
                  transition={{
                    repeat: Infinity,
                    duration: avatarState === 'thinking' ? 0.9 : 2.6,
                    delay: idx * 0.08,
                    ease: 'easeInOut',
                  }}
                />
              ))}
            </g>

            {/* Fox Body */}
            <ellipse cx="60" cy="76" rx="18" ry="14" fill="#f27319" stroke="#09090b" strokeWidth="1.5" />
            {/* Cream Chest Fur */}
            <ellipse cx="60" cy="78" rx="9" ry="8" fill="#fde6d2" />

            {/* Articulated Head Group */}
            <motion.g
              style={{ originX: '60px', originY: '52px' }}
              animate={{ rotate: headTilt }}
              transition={{ type: 'spring', stiffness: 220, damping: 26 }}
            >
              {/* Left & Right Ears with Dark Inner Markings */}
              <polygon points="36,44 26,16 50,34" fill="#f27319" stroke="#09090b" strokeWidth="1.5" />
              <polygon points="37,40 31,22 46,34" fill="#18181b" />
              <polygon points="84,44 94,16 70,34" fill="#f27319" stroke="#09090b" strokeWidth="1.5" />
              <polygon points="83,40 89,22 74,34" fill="#18181b" />

              {/* Head */}
              <ellipse cx="60" cy="48" rx="22" ry="17" fill="#f27319" stroke="#09090b" strokeWidth="1.5" />

              {/* Dark Eye-Mask Markings */}
              <path d="M42,46 Q48,40 54,46 Q48,50 42,46 Z" fill="#18181b" />
              <path d="M66,46 Q72,40 78,46 Q72,50 66,46 Z" fill="#18181b" />

              {/* Expressive Crimson Eyes with Cursor Tracking & Blink */}
              <g transform={`translate(${eyeOffset.x}, ${eyeOffset.y})`}>
                <ellipse
                  cx="48"
                  cy="46"
                  rx="3.2"
                  ry={isBlinking ? 0.5 : 3.6}
                  fill="#dc2626"
                />
                <ellipse
                  cx="72"
                  cy="46"
                  rx="3.2"
                  ry={isBlinking ? 0.5 : 3.6}
                  fill="#dc2626"
                />
                {!isBlinking && (
                  <>
                    <circle cx="49" cy="45" r="1" fill="#ffffff" />
                    <circle cx="73" cy="45" r="1" fill="#ffffff" />
                  </>
                )}
              </g>

              {/* Goggles equipped during 'demonstrating' state */}
              {avatarState === 'demonstrating' && (
                <g>
                  <rect x="40" y="40" width="16" height="11" rx="3" fill="#0dbfef" fillOpacity="0.35" stroke="#0dbfef" strokeWidth="1.5" />
                  <rect x="64" y="40" width="16" height="11" rx="3" fill="#0dbfef" fillOpacity="0.35" stroke="#0dbfef" strokeWidth="1.5" />
                  <line x1="56" y1="45" x2="64" y2="45" stroke="#0dbfef" strokeWidth="1.5" />
                </g>
              )}

              {/* Nose & Mouth (animates when speaking) */}
              <polygon points="58,54 62,54 60,57" fill="#09090b" />
              <motion.ellipse
                cx="60"
                cy="60"
                rx="3"
                ry={avatarState === 'speaking' ? 2.8 : 0.8}
                fill="#09090b"
                animate={
                  avatarState === 'speaking' && !prefersReducedMotion
                    ? { ry: [0.8, 3, 1, 2.6, 0.8] }
                    : undefined
                }
                transition={{ repeat: Infinity, duration: 0.35 }}
              />
            </motion.g>
          </svg>

          {isAlert && (
            <ShieldAlert className="absolute -top-2 -left-2 h-5 w-5 text-red-500 bg-zinc-950 rounded-full p-0.5" />
          )}
        </motion.button>
      </div>
    </>
  );
}
