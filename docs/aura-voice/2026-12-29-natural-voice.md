# Aura natural voice and conversation, 2026-12-29 (draft 3.4.0, NOT live)

Brief: "Aura: Human-Like Voice and Natural Conversation Optimization". Nothing here is published to the live line. Live stays Aura 3.3.4 on Lily (eleven_v4_turbo, temperature 1.35) until Shine approves.

## 1. Live configuration, checkpointed
Snapshot of both live agents and their LLMs: `docs/aura-voice/checkpoint-3.3.4/` (line-agent.json, line-llm.json, outbound-agent.json, outbound-llm.json).

| | Inbound line (agent_ece0...3419) | Outbound (agent_1a36...d1ea) |
|---|---|---|
| Prompt | Aura 3.3.4 customer_first, 37,391 chars | Outbound Aura 1.1.0, 11,238 chars |
| LLM | gpt-5.5 standard | gpt-5.5 standard |
| Voice | 11labs-Lily (Retell's own ElevenLabs Lily), eleven_v4_turbo, temperature 1.35, speed default | 11labs-Lily, eleven_flash_v2_5, temperature 1 |
| Timing | responsiveness 0.9, interruption 0.8, backchannel on 0.5 (mm-hmm, yeah, oh nice, right), reminders Retell default (10 s, 1), denoise default, end after 30 s silence | responsiveness 0.9, interruption 0.8, backchannel off, end after 20 s silence |
| Greeting | can't be interrupted; interruptions on after it | same |

Lily is still a supported Retell standard voice (listed by /list-voices, used on every call today). It is Retell's own voice, not an ElevenLabs Voice Library ID, so the Infinity migration of ElevenLabs default voices does not apply to it directly. No deprecation notice found.

## 2. Voice candidates
| Voice | ElevenLabs ID | Library listing | Verdict |
|---|---|---|---|
| Alexandra | kdmDKE6EkgrWrrykO9Qt | American, young, conversational | blind test; imported to Retell (custom_voice_ea56...) |
| Jessica Anne Bogart | g6xIsTj2HwM6VR4iXFCw | American, middle aged, conversational | blind test; imported (custom_voice_5607...) |
| Hope | OYTbf65OHHFELVut7v2H | American, young, conversational | blind test; imported (custom_voice_e70e...) |
| Cassidy | 56AoDkrOh6qfVPDXZ7Pt | American, middle aged, conversational | blind test; imported (custom_voice_f6f2...) |
| Eryn (brief's ID) | dj3G1R1ilKoFKhBnWOzG | US Southern, storytelling | out: not neutral American |
| Florence | 22N9cF8z0o7y23njdyaY | British, narrative storyteller | out: British audiobook voice |
| Juniper (newer) | aMSt68OGf4xUZAnLpTU8 | American, middle aged, "great for ConvoAI" | blind test |
| Eryn, AI assistant (newer) | DXFkLCBUTmvXpp2QwZjA | American, middle aged, customer service | blind test |
| Lauren (newer) | DODLEQrClDo8wCz460ld | American, middle aged, warm | blind test |

All four imported voices are accepted by Retell on eleven_v4_turbo at temperature 1.35 (checked by creating and deleting a temporary agent). The three newer voices get imported only if they reach the phone round.

Blind test: artifact "Aura voice blind test" (claude.ai). Same two-line script, ElevenLabs eleven_v4_turbo, each voice's default settings, band-limited to 300 to 3400 Hz at 8 kHz like a phone line, loudness-matched. The sample-to-voice key is kept off the page and out of git until Shine has answered.

Why not Retell audio for every sample: Retell's web call moved to a WebRTC gateway (v2 retired), and Retell refuses a call from its number to itself, so a recording through Retell's own pipeline needs a real phone. Lily (Retell's voice) therefore cannot read the same script without a call; she goes into the phone round.

## 3. Speech settings
Retell exposes: voice_model, voice_temperature (0 to 2, its stability control), voice_speed, volume, enable_dynamic_voice_speed, and expressive mode (platform voices only, not ElevenLabs). There is no separate stability, similarity or style field on Retell. Recommendation: keep eleven_v4_turbo and temperature 1.35 (Shine's own pick from samples D and E), speed 1.0. Change one thing at a time in the phone round. Not measured yet.

## 4. Timing (candidate, opt-in)
`RETELL_LINE_TIMING=candidate node scripts/retell-line-agent.mjs` adds reminder_trigger_ms 15000, enable_dynamic_responsiveness true and denoising_mode noise-and-background-speech-cancellation. All three accepted by Retell. Not tested on audio yet. Without the variable the agent is exactly 3.3.4's.

## 5. Conversation draft 3.4.0 (branch aura-3.4-natural)
New SHOWCASE swaps in lib/aura-prompt.js: LISTEN FIRST (take every detail given at once, never re-ask, corrections said back once), READ THE MOMENT (celebration, milestone, disappointment, short on time, "give me a second", price hesitation into the existing budget steps), SHORT TURNS ALWAYS (three short sentences, one paragraph; from Shine's 6:27 pm test call, where one reply ran about 75 words in three paragraphs), AFTER A PRICE stop, end when they are done, words to avoid, numbers said clearly, tool lines that never claim success early, and the real-person answer in the brief's words. request_callback and send_summary now say a few words while they run. No price, booking, disclosure, order or callback rule changed (tests 39 and 41 check the business rules are still word for word).

lib/call-quality.js: naturalness() counts turns, words per turn, turns over 40 and 60 words, repeated questions, hollow openers, the same opener twice running, "I completely understand", apologies, "anything else", caller asking to repeat, caller wanting a person, frustration, emotional moments, and latency p50s. It is saved inside aura_calls.quality.naturalness, never adds a business flag and never changes quality_score or needs_review. Voice realism and warmth are not measurable from a transcript.

## 6. Results
Measured:
- Regression: customer-first 42/42, scenarios 63/63, voice-retell all passed, availability, date-check, event-date, funnel 23/23, lead-score 23/23, link-offer, audit 11/11, bark 13/13, messaging 52/52, outbound 56/56, refunds, repeat-lead, reply-coach, short-links, show 11/11, song-lyrics. (Concurrency shell tests need a local Postgres; not run.)
- Practice calls (Retell text simulation, tools mocked, nothing sent): draft 3.4.0 7/7 and 3/3; live 3.3.4 5/5 and 3/3 on the same cases. The judge passes both, so the business behaviour is unchanged, but the text test does not separate them on naturalness.
- Transcript measures, 3.3.4 vs 3.4.0: mixed. 3.4.0 kept every detail in the several-details case and asked the brief's example question; it acknowledged changed details in a few words. Hollow openers 4 to 2 across cases. Average words per turn went up a little (the question now rides in the same turn); 3.4.0 still had a few turns just over 40 words in text tests. The always-March-6 calendar mock causes date loops in both and is a test artifact.
- Real latency (Retell, last calls): e2e p50 1.4 to 1.7 s, LLM p50 0.5 to 1.2 s (p90 3.0 s on Shine's 6.5 min test), TTS p50 0.14 to 0.35 s. The LLM, not the voice, is the slow part.

Not measured: anything about how the voices sound on a live call, interruption feel, timing changes. Those need the phone round.

## 7. Rollback
- Voice: `RETELL_LINE_VOICE=11labs-Lily` (the default) and republish; or PATCH the agent from checkpoint-3.3.4/line-agent.json.
- Speech settings: in scripts/retell-line-agent.mjs (git history); 3.3.4 values are in the checkpoint.
- Timing: publish without RETELL_LINE_TIMING.
- Prompt: main is 3.3.4; publishing from main restores it (`node scripts/retell-line-agent.mjs --apply`).
- LLM: unchanged (gpt-5.5).
