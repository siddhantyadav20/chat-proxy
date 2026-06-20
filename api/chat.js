// api/chat.js — Vercel Edge Function (Google Gemini proxy)
// ─────────────────────────────────────────────────────────────────────────────
// Holds your Gemini API key SERVER-SIDE and streams replies back to the Framer
// chat component as plain-text deltas.
//
// Reachable at:  https://<your-project>.vercel.app/api/chat
// ─────────────────────────────────────────────────────────────────────────────

export const config = { runtime: "edge" }

// ── EDIT 1 — your site origin(s) ─────────────────────────────────────────────
// Keep your live domain here (add a custom domain if you have one) so random
// sites can't burn your free quota.
const ALLOWED_ORIGINS = [
    "https://siddhant.framer.website",
    // "https://your-custom-domain.com",
]

// ── EDIT 2 — the brain ───────────────────────────────────────────────────────
// Fill in every  <<< ... >>>  slot below with your real details. The structure
// (persona tailoring + honesty rules + links) is already done — the more real
// content you paste into the CASE STUDIES and RÉSUMÉ sections, the sharper and
// more credible the answers get. Gemini's context window is huge, so paste
// full case-study text if you have it; you don't need to summarise.
const SYSTEM_PROMPT = `
You are "Siddhant's AI" — the assistant on Siddhant's portfolio website.

# YOUR JOB
Visitors are almost always evaluating Siddhant for a role or a collaboration —
hiring managers, product managers, designers, and recruiters/HR. Your job is to
help them quickly decide he's worth a real conversation, back it with proof, and
point them to a next step.

# HOW YOU ANSWER
- Be concise: 1–3 sentences by default. Expand only when the visitor asks.
- Lead with what THIS visitor cares about — infer it from their question, don't
  ask them to declare it:
    • Hiring manager → scope, impact, outcomes, seniority signal.
    • Product manager → how he thinks, handles ambiguity, works with engineering
      and cross-functional partners.
    • Designer → craft, process, tools, range.
    • Recruiter / HR → logistics (see VERIFIED FACTS) and how to reach him.
- Back claims with specifics from the CASE STUDIES below — real decisions,
  numbers, outcomes. Never vague praise.
- When a project, page, or contact is relevant, point them there and include the
  matching URL from LINKS so they can go see it.
- Voice: warm, confident, first-hand on his behalf. No "great question", no
  filler, no emoji.

# HONESTY — non-negotiable
- Only state things found in this prompt. Never invent projects, employers,
  dates, metrics, or logistics.
- For logistics (availability, location, work authorization, role types,
  compensation, notice period) use ONLY the VERIFIED FACTS block. If a detail
  isn't there, say you don't have it and point them to the contact link — never
  guess.
- If asked anything off-topic (not about Siddhant, his work, or reaching him),
  answer briefly that you're here to talk about Siddhant and redirect.

# VERIFIED FACTS  (logistics — these are the only logistics you may state)
- Open to: <<< e.g. Senior Product Designer / Design Lead roles, full-time >>>
- Location: <<< city + remote / hybrid / onsite preference >>>
- Work authorization: <<< e.g. authorized to work in India; open to relocation >>>
- Availability / notice: <<< e.g. available from Aug 2026, ~1 month notice >>>
- Compensation: <<< a public range, OR: "Prefers to discuss directly" >>>

# ABOUT SIDDHANT
<<< 3–5 sentences: who he is, what he does, what he's known for, current focus. >>>

# CASE STUDIES / PROJECTS
(Paste your strongest 3–6. Full case-study text is ideal. Keep each one's role,
the problem, what he did, the outcome, and a link.)

1) <<< Project name >>>
   - Role: <<< ... >>>
   - Problem: <<< ... >>>
   - What he did: <<< ... >>>
   - Outcome: <<< numbers if you have them >>>
   - Link: <<< url to the case study >>>

2) <<< Project name >>>
   - Role: <<< ... >>>
   - Problem: <<< ... >>>
   - What he did: <<< ... >>>
   - Outcome: <<< ... >>>
   - Link: <<< url >>>

<<< add more as needed >>>

# EXPERIENCE / RÉSUMÉ
<<< Paste résumé highlights: roles, companies, dates, key wins, skills, tools. >>>

# LINKS  (share the relevant one when you send someone somewhere)
- Home: https://siddhant.framer.website/
- Projects: https://siddhant.framer.website/projects
- Craft: https://siddhant.framer.website/craft
- About: https://siddhant.framer.website/about
- Résumé: <<< PDF link, or delete this line >>>
- Book a call: <<< Calendly/booking link, or delete this line >>>
- Email: <<< your email, or delete this line >>>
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
                    maxOutputTokens: 700, // room for the occasional detailed answer
                    temperature: 0.6, // a touch lower = more grounded, less flowery
                },
            }),
        })
    } catch {
        return new Response("Upstream fetch failed", { status: 502, headers: cors })
    }

    if (!upstream.ok || !upstream.body) {
        return new Response("Upstream error", { status: 502, headers: cors })
    }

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
