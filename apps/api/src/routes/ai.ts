import { Router, Request, Response } from 'express';
import { FoxChatRequestSchema, AvatarState } from '@ramprs/shared';
import { supabaseAdmin } from '../lib/supabaseAdmin.js';
import { env } from '../config/env.js';

export const aiRouter: Router = Router();

function writeSse(
  res: Response,
  payload: {
    avatarState: AvatarState;
    token?: string;
    targetSelector?: string;
    done?: boolean;
    securityAlert?: string;
  }
) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function detectGuidedTarget(message: string): { selector: string; hint: string } | null {
  const lower = message.toLowerCase();
  if (lower.includes('holo') || lower.includes('3d')) {
    return {
      selector: '[data-fox-target="holographic-hero"]',
      hint: 'I am highlighting our 3D Holographic Fresnel Core right here on the landing canvas.',
    };
  }
  if (lower.includes('shop') || lower.includes('drop') || lower.includes('product')) {
    return {
      selector: '[data-fox-target="featured-drops"]',
      hint: 'Take a look at our curated RAMPRS drops — every piece is crafted in heavyweight cotton or linen.',
    };
  }
  if (lower.includes('bag') || lower.includes('cart')) {
    return {
      selector: '[data-fox-target="cart-button"]',
      hint: 'You can open your RAMPRS shopping bag anytime from the top-right navigation bar.',
    };
  }
  return null;
}

/**
 * POST /api/ai/chat
 * Streaming SSE endpoint driving the interactive Nine-Tailed Orange Fox Avatar.
 * LLM API keys remain strictly on apps/api.
 */
aiRouter.post('/chat', async (req: Request, res: Response): Promise<void> => {
  const parsed = FoxChatRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid chat request', details: parsed.error.flatten() });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const { message, history } = parsed.data;
  const lower = message.toLowerCase();

  // Security Alert check
  if (
    lower.includes('bypass 2fa') ||
    lower.includes('sql injection') ||
    lower.includes('steal token') ||
    lower.includes('admin secret')
  ) {
    writeSse(res, {
      avatarState: 'alert',
      securityAlert: 'Zero-Trust Perimeter Active: Security policy violation detected.',
      token: 'Zero-Trust Perimeter is active. I cannot assist with bypassing Argon2id, TOTP 2FA, or the 5-Custodian Admin Quorum.',
    });
    writeSse(res, { avatarState: 'idle', done: true });
    res.end();
    return;
  }

  writeSse(res, { avatarState: 'thinking' });

  // Grounded catalog context from Supabase
  let catalogSummary = 'RAMPRS Minimalist Streetwear & Tailored Essentials';
  try {
    const { data: products } = await supabaseAdmin
      .from('products')
      .select('title, slug, fit_type')
      .eq('is_active', true)
      .limit(5);
    if (products && products.length > 0) {
      catalogSummary = products
        .map((p) => `${p.title} (${p.fit_type}, /products/${p.slug})`)
        .join('; ');
    }
  } catch {
    // Continue with default summary if DB is unreachable
  }

  const guidedTarget = detectGuidedTarget(message);
  if (guidedTarget) {
    writeSse(res, {
      avatarState: 'demonstrating',
      targetSelector: guidedTarget.selector,
      token: `${guidedTarget.hint} `,
    });
  }

  let responseText = '';
  const systemPrompt = `You are Kurama, the concise, refined Nine-Tailed Orange Fox AI concierge for RAMPRS luxury streetwear. Live catalog highlights: ${catalogSummary}. Keep replies under 3 sentences.`;

  if (env.GEMINI_API_KEY) {
    try {
      // Gemini requires contents to start with 'user' and alternate user/model turns
      const priorHistory = history.filter((h) => h.content.trim().length > 0);
      if (
        priorHistory.length > 0 &&
        priorHistory[priorHistory.length - 1].role === 'user' &&
        priorHistory[priorHistory.length - 1].content.trim() === message.trim()
      ) {
        priorHistory.pop();
      }
      while (priorHistory.length > 0 && priorHistory[0].role === 'assistant') {
        priorHistory.shift();
      }

      const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];
      for (const h of priorHistory) {
        const role = h.role === 'assistant' ? 'model' : 'user';
        const last = contents[contents.length - 1];
        if (last && last.role === role) {
          last.parts[0].text += `\n${h.content}`;
        } else {
          contents.push({ role, parts: [{ text: h.content }] });
        }
      }
      if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
        contents[contents.length - 1].parts[0].text = message;
      } else {
        contents.push({ role: 'user', parts: [{ text: message }] });
      }

      const callGeminiModel = async (modelId: string) =>
        fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              system_instruction: {
                parts: [{ text: systemPrompt }],
              },
              contents,
            }),
          }
        );

      const candidateModels = Array.from(
        new Set([env.GEMINI_MODEL, 'gemini-3.5-flash-lite', 'gemini-2.5-flash'])
      );
      let geminiRes = await callGeminiModel(candidateModels[0]);
      for (let i = 1; i < candidateModels.length && geminiRes.status === 404; i++) {
        console.warn(`⚠️ Gemini model "${candidateModels[i - 1]}" returned 404; trying ${candidateModels[i]}`);
        geminiRes = await callGeminiModel(candidateModels[i]);
      }

      if (geminiRes.ok) {
        const json = (await geminiRes.json()) as {
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string }> };
          }>;
        };
        responseText = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
      } else {
        const errBody = await geminiRes.text();
        console.error(`❌ Gemini API HTTP ${geminiRes.status}:`, errBody);
      }
    } catch (err) {
      console.error('❌ Gemini API fetch error:', err);
    }
  } else if (env.LLM_API_KEY) {
    try {
      const llmRes = await fetch(env.LLM_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.LLM_API_KEY}`,
        },
        body: JSON.stringify({
          model: env.LLM_MODEL,
          stream: false,
          messages: [
            { role: 'system', content: systemPrompt },
            ...history,
            { role: 'user', content: message },
          ],
        }),
      });

      if (llmRes.ok) {
        const json = (await llmRes.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        responseText = json.choices?.[0]?.message?.content?.trim() || '';
      }
    } catch {
      // Fall back to grounded concierge response below
    }
  }

  if (!responseText) {
    if (lower.includes('size') || lower.includes('fit')) {
      responseText =
        'RAMPRS silhouettes span Slim, Regular, Oversized, and Relaxed fits across XS–XXL. Open any product page to inspect exact chest, shoulder, and length measurements in the Size Guide.';
    } else if (lower.includes('2fa') || lower.includes('security') || lower.includes('lock')) {
      responseText =
        'Your RAMPRS session is protected by Argon2id hashing, mandatory RFC 6238 TOTP 2FA, and an automatic HTTP 423 Idle Lock Screen after 5 minutes of inactivity.';
    } else {
      responseText = `Welcome to RAMPRS. Featured pieces right now include ${catalogSummary}. Ask me about sizing, fabric care, holographic drops, or order tracking.`;
    }
  }

  // Stream tokens cleanly with speaking state
  const words = responseText.split(' ');
  for (let i = 0; i < words.length; i++) {
    const chunk = (i === 0 && !guidedTarget ? '' : ' ') + words[i];
    writeSse(res, { avatarState: 'speaking', token: chunk });
    await new Promise((resolve) => setTimeout(resolve, 28));
  }

  res.write(`data: ${JSON.stringify({ avatarState: 'idle', done: true })}\n\n`);
  res.end();
});

/**
 * POST /api/ai/tts
 * Server-side ElevenLabs TTS proxy for Kurama's voice (keeps ELEVENLABS_API_KEY strictly on apps/api).
 */
aiRouter.post('/tts', async (req: Request, res: Response): Promise<void> => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) {
    res.status(400).json({ error: 'Text is required for TTS' });
    return;
  }

  if (!env.ELEVENLABS_API_KEY) {
    res.status(503).json({
      error: 'ELEVENLABS_NOT_CONFIGURED',
      fallback: true,
    });
    return;
  }

  try {
    const elevenRes = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(env.ELEVENLABS_VOICE_ID)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
          'xi-api-key': env.ELEVENLABS_API_KEY,
        },
        body: JSON.stringify({
          text: text.slice(0, 1200),
          model_id: 'eleven_multilingual_v2',
          voice_settings: {
            stability: 0.45,
            similarity_boost: 0.78,
          },
        }),
      }
    );

    if (!elevenRes.ok) {
      res.status(502).json({ error: 'ELEVENLABS_UPSTREAM_ERROR', fallback: true });
      return;
    }

    const audioBuffer = Buffer.from(await elevenRes.arrayBuffer());
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(audioBuffer);
  } catch {
    res.status(502).json({ error: 'ELEVENLABS_FETCH_FAILED', fallback: true });
  }
});
