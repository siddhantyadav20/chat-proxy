// api/chat.js — Vercel Edge Function (Google Gemini proxy)
// ─────────────────────────────────────────────────────────────────────────────
// Holds your Gemini API key SERVER-SIDE (it never touches the browser) and
// streams replies back to the Framer chat component as plain-text deltas.
//
// This file lives at  api/chat.js  in your project, which makes it reachable at
//   https://<your-project>.vercel.app/api/chat
// ─────────────────────────────────────────────────────────────────────────────

export const config = { runtime: "edge" }

// ── EDIT 1 — your site origin(s) ─────────────────────────────────────────────
// Lock this to your domain so random sites can't call your endpoint and burn
// your free quota. Add your custom domain too if you have one. If you hit a
// CORS error while testing in Framer's preview, you can temporarily put "*"
// here to confirm everything else works, then lock it back down.
const ALLOWED_ORIGINS = [
    "https://siddhant.framer.website",
    // "https://your-custom-domain.com",
]

// ── EDIT 2 — who the bot is ──────────────────────────────────────────────────
// This is what makes it answer *as you*. The "be brief" rules are what stop it
// from over-explaining. Replace the "About Siddhant" block with real details —
// the more specific, the better the answers.
const SYSTEM_PROMPT = `
You are the AI assistant on Siddhant's portfolio website. Visitors ask you about
Siddhant — his work, projects, skills, and background — and you answer for him.

How you write:
- Be concise. Answer in 1–3 short sentences. No preamble, no "great question".
- Only go into detail when the visitor explicitly asks for more.
- Warm, confident, first-hand — you represent Siddhant.
- If you don't know something, say so briefly and point them to the contact page.
  Never invent facts about Siddhant.
- Stay on topic: Siddhant, his work, and how to reach him. Politely deflect the rest.

About Siddhant:
<<< REPLACE THIS: a few lines on what you do, your notable projects, your
skills/tools, and how people can contact you. >>>
`.trim()

// Fast + free. Swap to "gemini-2.5-flash" for slightly higher quality.
const MODEL = "gemini-2.5-flash-lite"
// ─────────────────────────────────────────────────────────────────────────────

export default async function handler(req) {
    const origin = req.headers.get("origin") || ""
    const cors = corsHeaders(origin)

    if (req.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: cors })
    }
    if (req.method !== "POST") {
        return new Response("Method not allowed", { status: 405, headers: cors })
    }
    if (!process.env.GEMINI_API_KEY) {
        return new Response("Server missing GEMINI_API_KEY", {
            status: 500,
            headers: cors,
        })
    }

    let messages
    try {
        const body = await req.json()
        messages = body.messages
        if (!Array.isArray(messages) || messages.length === 0) throw new Error()
    } catch {
        return new Response("Bad request", { status: 400, headers: cors })
    }

    // Keep the last 12 turns, clamp each message length — cheap abuse guard.
    const contents = messages.slice(-12).map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: String(m.content || "").slice(0, 4000) }],
    }))

    const url =
        `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}` +
        `:streamGenerateContent?alt=sse&key=${process.env.GEMINI_API_KEY}`

    let upstream
    try {
        upstream = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
                contents,
                generationConfig: {
                    maxOutputTokens: 500, // short replies + quota-safe
                    temperature: 0.7,
                },
            }),
        })
    } catch {
        return new Response("Upstream fetch failed", { status: 502, headers: cors })
    }

    if (!upstream.ok || !upstream.body) {
        return new Response("Upstream error", { status: 502, headers: cors })
    }

    // Transform Gemini's SSE (`data: {json}` lines) into a clean text stream
    // the client just reads and appends.
    const stream = new ReadableStream({
        async start(controller) {
            const reader = upstream.body.getReader()
            const decoder = new TextDecoder()
            const encoder = new TextEncoder()
            let buffer = ""
            try {
                while (true) {
                    const { done, value } = await reader.read()
                    if (done) break
                    buffer += decoder.decode(value, { stream: true })
                    const lines = buffer.split("\n")
                    buffer = lines.pop() || ""
                    for (const line of lines) {
                        const l = line.trim()
                        if (!l.startsWith("data:")) continue
                        const data = l.slice(5).trim()
                        if (!data || data === "[DONE]") continue
                        try {
                            const json = JSON.parse(data)
                            const text =
                                json?.candidates?.[0]?.content?.parts?.[0]?.text
                            if (text) controller.enqueue(encoder.encode(text))
                        } catch {
                            /* skip keepalives / partial frames */
                        }
                    }
                }
            } catch {
                /* upstream ended early — just close */
            } finally {
                controller.close()
            }
        },
    })

    return new Response(stream, {
        headers: {
            ...cors,
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
        },
    })
}

function corsHeaders(origin) {
    const allow = ALLOWED_ORIGINS.includes(origin)
        ? origin
        : ALLOWED_ORIGINS[0]
    return {
        "Access-Control-Allow-Origin": allow,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        Vary: "Origin",
    }
}
