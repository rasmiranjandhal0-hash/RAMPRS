'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Send, X, Sparkles, ShieldAlert, Mic, MicOff, Volume2, VolumeX } from 'lucide-react';
import type { AvatarState, FoxSseEvent } from '@ramprs/shared';

interface BrowserSpeechRecognitionEvent {
  results: {
    [index: number]: {
      [index: number]: {
        transcript: string;
      };
    };
  };
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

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
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [isListeningVoice, setIsListeningVoice] = useState(false);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

  const speakResponse = useCallback(
    async (text: string) => {
      if (!voiceEnabled || typeof window === 'undefined') {
        setAvatarState('idle');
        return;
      }

      // 1. Try server-side ElevenLabs Voice ID (ELEVENLABS_VOICE_ID / ELEVENLABS_API_KEY)
      try {
        const ttsRes = await fetch(`${apiUrl}/api/ai/tts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ text }),
        });

        if (ttsRes.ok) {
          const blob = await ttsRes.blob();
          const url = URL.createObjectURL(blob);
          const audio = new Audio(url);
          audio.onplay = () => setAvatarState('speaking');
          audio.onended = () => {
            URL.revokeObjectURL(url);
            setAvatarState('idle');
          };
          audio.onerror = () => {
            URL.revokeObjectURL(url);
            setAvatarState('idle');
          };
          await audio.play();
          return;
        }
      } catch {
        // Fall back to browser SpeechSynthesis below
      }

      // 2. Fallback to browser SpeechSynthesis if ElevenLabs API key is not configured yet
      if (!('speechSynthesis' in window)) {
        setAvatarState('idle');
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = 1.03;
        utterance.pitch = 1.05;
        utterance.onstart = () => setAvatarState('speaking');
        utterance.onend = () => setAvatarState('idle');
        utterance.onerror = () => setAvatarState('idle');
        window.speechSynthesis.speak(utterance);
      } catch {
        setAvatarState('idle');
      }
    },
    [apiUrl, voiceEnabled]
  );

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

  const sendMessage = useCallback(
    async (rawMessage: string) => {
      const trimmed = rawMessage.trim();
      if (!trimmed) return;

      const nextHistory = [...messages, { role: 'user' as const, content: trimmed }];
      setMessages([...nextHistory, { role: 'assistant', content: '' }]);
      setInput('');
      setAvatarState('thinking');

      let fullReply = '';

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
              fullReply += evt.token;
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

        if (fullReply.trim()) {
          speakResponse(fullReply.trim());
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
    },
    [apiUrl, messages, speakResponse]
  );

  function handleSend(e: React.FormEvent) {
    e.preventDefault();
    void sendMessage(input);
  }

  function toggleVoiceInput() {
    if (typeof window === 'undefined') return;
    if (isListeningVoice && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListeningVoice(false);
      setAvatarState('idle');
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionConstructor;
      webkitSpeechRecognition?: SpeechRecognitionConstructor;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: 'Voice input requires Chrome or Edge SpeechRecognition support.',
        },
      ]);
      return;
    }

    const recognition = new SpeechRec();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setIsListeningVoice(true);
      setAvatarState('listening');
    };
    recognition.onend = () => {
      setIsListeningVoice(false);
    };
    recognition.onerror = () => {
      setIsListeningVoice(false);
      setAvatarState('idle');
    };
    recognition.onresult = (event: BrowserSpeechRecognitionEvent) => {
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (transcript) {
        void sendMessage(transcript);
      }
    };

    recognitionRef.current = recognition;
    recognition.start();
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
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !voiceEnabled;
                      setVoiceEnabled(next);
                      if (!next && typeof window !== 'undefined' && 'speechSynthesis' in window) {
                        window.speechSynthesis.cancel();
                        setAvatarState('idle');
                      }
                    }}
                    aria-label={voiceEnabled ? 'Mute Kurama Voice' : 'Enable Kurama Voice'}
                    title={voiceEnabled ? 'Voice Output On' : 'Voice Output Muted'}
                    className={`p-1 transition-colors ${
                      voiceEnabled ? 'text-[#f27319]' : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    {voiceEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
                  </button>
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
                <button
                  type="button"
                  onClick={toggleVoiceInput}
                  aria-label={isListeningVoice ? 'Stop Listening' : 'Speak to Kurama'}
                  title="Speak to Kurama"
                  className={`px-3.5 transition-colors ${
                    isListeningVoice
                      ? 'bg-red-500/20 text-red-400 animate-pulse'
                      : 'text-zinc-400 hover:text-[#f27319] hover:bg-zinc-900'
                  }`}
                >
                  {isListeningVoice ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </button>
                <input
                  type="text"
                  value={input}
                  onFocus={() => setAvatarState('listening')}
                  onBlur={() => avatarState === 'listening' && setAvatarState('idle')}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={isListeningVoice ? 'Listening to your voice...' : 'Ask or speak to Kurama...'}
                  className="flex-1 bg-transparent px-3 py-3 text-xs text-white placeholder-zinc-500 focus:outline-none"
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

        {/* Interactive Nine-Tailed Orange Fox Avatar (Chibi Kurama Reference Match) */}
        <motion.button
          type="button"
          onClick={() => {
            const next = !isOpen;
            setIsOpen(next);
            setAvatarState(next ? 'listening' : 'idle');
          }}
          aria-label="Toggle Kurama Nine-Tailed Fox AI Assistant"
          whileHover={prefersReducedMotion ? undefined : { scale: 1.06 }}
          whileTap={prefersReducedMotion ? undefined : { scale: 0.95 }}
          animate={
            prefersReducedMotion
              ? undefined
              : {
                  y: avatarState === 'speaking' ? [0, -6, 0] : [0, -3.5, 0],
                }
          }
          transition={{
            repeat: Infinity,
            duration: avatarState === 'speaking' ? 0.45 : 2.8,
            ease: 'easeInOut',
          }}
          className={`relative flex h-28 w-32 items-center justify-center bg-transparent focus:outline-none ${
            isAlert
              ? 'drop-shadow-[0_0_18px_rgba(239,68,68,0.85)]'
              : avatarState === 'thinking'
                ? 'drop-shadow-[0_0_18px_rgba(242,115,25,0.75)]'
                : 'drop-shadow-[0_10px_18px_rgba(0,0,0,0.45)]'
          }`}
        >
          <svg viewBox="0 0 220 170" className="h-full w-full overflow-visible">
            <defs>
              <linearGradient id="kuramaFur" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#ff7b1c" />
                <stop offset="100%" stopColor="#e85d0c" />
              </linearGradient>
              <linearGradient id="kuramaTailShade" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#f97316" />
                <stop offset="100%" stopColor="#c2410c" />
              </linearGradient>
            </defs>

            {/* 9 Lush Pointed Tails Fanning Behind Body (Exact Reference Fan Silhouette) */}
            <g transform="translate(110, 128)">
              {TAIL_ANGLES.map((baseAngle, idx) => {
                const isOuter = Math.abs(baseAngle) >= 39;
                const scaleLen = isOuter ? 0.92 : 1.04;
                return (
                  <motion.g
                    key={idx}
                    style={{ originX: '0px', originY: '0px' }}
                    animate={
                      prefersReducedMotion
                        ? { rotate: baseAngle }
                        : {
                            rotate:
                              avatarState === 'thinking'
                                ? [baseAngle - 11, baseAngle + 11, baseAngle - 11]
                                : avatarState === 'speaking'
                                  ? [baseAngle - 7, baseAngle + 7, baseAngle - 7]
                                  : [baseAngle - 3.5, baseAngle + 3.5, baseAngle - 3.5],
                          }
                    }
                    transition={{
                      repeat: Infinity,
                      duration: avatarState === 'thinking' ? 0.85 : 2.6,
                      delay: idx * 0.08,
                      ease: 'easeInOut',
                    }}
                  >
                    <path
                      d={`M 0 0 C -18 -26, -24 -64, 0 ${-92 * scaleLen} C 24 -64, 18 -26, 0 0 Z`}
                      fill={idx % 2 === 0 ? 'url(#kuramaFur)' : 'url(#kuramaTailShade)'}
                      stroke="#181210"
                      strokeWidth="2.2"
                      strokeLinejoin="round"
                    />
                  </motion.g>
                );
              })}
            </g>

            {/* Seated Chibi Body & Paws */}
            <g>
              {/* Hind Paws tucked on left/right */}
              <ellipse cx="86" cy="137" rx="13" ry="8" fill="#e85d0c" stroke="#181210" strokeWidth="2.2" />
              <ellipse cx="134" cy="137" rx="13" ry="8" fill="#e85d0c" stroke="#181210" strokeWidth="2.2" />

              {/* Torso */}
              <path
                d="M 82 110 C 78 134, 86 144, 110 144 C 134 144, 142 134, 138 110 Z"
                fill="url(#kuramaFur)"
                stroke="#181210"
                strokeWidth="2.2"
              />

              {/* Front Paws */}
              <ellipse cx="97" cy="135" rx="8" ry="11" fill="#ff7b1c" stroke="#181210" strokeWidth="2.2" />
              <ellipse cx="123" cy="135" rx="8" ry="11" fill="#ff7b1c" stroke="#181210" strokeWidth="2.2" />
              <line x1="95" y1="141" x2="95" y2="145" stroke="#181210" strokeWidth="1.5" />
              <line x1="99" y1="141" x2="99" y2="145" stroke="#181210" strokeWidth="1.5" />
              <line x1="121" y1="141" x2="121" y2="145" stroke="#181210" strokeWidth="1.5" />
              <line x1="125" y1="141" x2="125" y2="145" stroke="#181210" strokeWidth="1.5" />
            </g>

            {/* Articulated Head & Giant Flared Ears */}
            <motion.g
              style={{ originX: '110px', originY: '95px' }}
              animate={{ rotate: headTilt }}
              transition={{ type: 'spring', stiffness: 220, damping: 26 }}
            >
              {/* Left Giant Flared Ear + Dark Inner Marking */}
              <path
                d="M 74 74 C 54 50, 42 26, 46 14 C 62 22, 84 40, 96 64 Z"
                fill="url(#kuramaFur)"
                stroke="#181210"
                strokeWidth="2.3"
                strokeLinejoin="round"
              />
              <path
                d="M 74 68 C 58 48, 50 30, 52 21 C 64 28, 80 42, 90 61 Z"
                fill="#181210"
              />

              {/* Right Giant Flared Ear + Dark Inner Marking */}
              <path
                d="M 146 74 C 166 50, 178 26, 174 14 C 158 22, 136 40, 124 64 Z"
                fill="url(#kuramaFur)"
                stroke="#181210"
                strokeWidth="2.3"
                strokeLinejoin="round"
              />
              <path
                d="M 146 68 C 162 48, 170 30, 168 21 C 156 28, 140 42, 130 61 Z"
                fill="#181210"
              />

              {/* Chibi Head with Cheek Tufts */}
              <path
                d="M 68 92 C 62 90, 62 84, 70 81 C 72 64, 88 56, 110 56 C 132 56, 148 64, 150 81 C 158 84, 158 90, 152 92 C 154 106, 136 118, 110 118 C 84 118, 66 106, 68 92 Z"
                fill="url(#kuramaFur)"
                stroke="#181210"
                strokeWidth="2.3"
                strokeLinejoin="round"
              />

              {/* Dark Sweeping Eye-Mask Markings */}
              <path
                d="M 76 80 C 82 72, 96 74, 102 84 C 96 86, 86 96, 75 94 C 72 90, 72 84, 76 80 Z"
                fill="#181210"
              />
              <path
                d="M 144 80 C 138 72, 124 74, 118 84 C 124 86, 134 96, 145 94 C 148 90, 148 84, 144 80 Z"
                fill="#181210"
              />

              {/* Expressive Crimson Eyes with Cursor Tracking & Blink */}
              <g transform={`translate(${eyeOffset.x}, ${eyeOffset.y})`}>
                {/* Left Eye */}
                <ellipse
                  cx="89"
                  cy="85"
                  rx="7"
                  ry={isBlinking ? 0.8 : 7.5}
                  fill="#dc2626"
                  stroke="#181210"
                  strokeWidth="1.2"
                />
                {/* Right Eye */}
                <ellipse
                  cx="131"
                  cy="85"
                  rx="7"
                  ry={isBlinking ? 0.8 : 7.5}
                  fill="#dc2626"
                  stroke="#181210"
                  strokeWidth="1.2"
                />
                {!isBlinking && (
                  <>
                    {/* Slit Pupils */}
                    <ellipse cx="89" cy="85.5" rx="1.6" ry="4.8" fill="#181210" />
                    <ellipse cx="131" cy="85.5" rx="1.6" ry="4.8" fill="#181210" />
                    {/* Specular Highlights */}
                    <circle cx="91.5" cy="82" r="2" fill="#ffffff" />
                    <circle cx="133.5" cy="82" r="2" fill="#ffffff" />
                  </>
                )}
              </g>

              {/* Goggles equipped during 'demonstrating' state */}
              {avatarState === 'demonstrating' && (
                <g>
                  <rect x="76" y="74" width="26" height="19" rx="5" fill="#0dbfef" fillOpacity="0.35" stroke="#0dbfef" strokeWidth="2.2" />
                  <rect x="118" y="74" width="26" height="19" rx="5" fill="#0dbfef" fillOpacity="0.35" stroke="#0dbfef" strokeWidth="2.2" />
                  <line x1="102" y1="83" x2="118" y2="83" stroke="#0dbfef" strokeWidth="2.2" />
                </g>
              )}

              {/* Fox Nose & Cute Mouth */}
              <polygon points="107,96 113,96 110,100" fill="#181210" />
              {avatarState === 'speaking' ? (
                <motion.ellipse
                  cx="110"
                  cy="106"
                  rx="4.5"
                  ry={3.5}
                  fill="#7f1d1d"
                  stroke="#181210"
                  strokeWidth="1.6"
                  animate={prefersReducedMotion ? undefined : { ry: [1.5, 4.2, 2, 3.8, 1.5] }}
                  transition={{ repeat: Infinity, duration: 0.35 }}
                />
              ) : (
                <path
                  d="M 103 103 Q 106.5 107 110 102 Q 113.5 107 117 103"
                  fill="none"
                  stroke="#181210"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              )}
            </motion.g>
          </svg>

          {isAlert && (
            <ShieldAlert className="absolute -top-1 -left-1 h-5 w-5 text-red-500 bg-zinc-950 rounded-full p-0.5" />
          )}
        </motion.button>
      </div>
    </>
  );
}
