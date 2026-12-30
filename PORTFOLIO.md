---
# =============================================================================
# PORTFOLIO.md — CushLabs AI Voice Agent
# =============================================================================
portfolio_enabled: true
portfolio_priority: 3
portfolio_featured: true
portfolio_last_reviewed: "2026-09-13"

title: "AI Voice Agent Platform"
tagline: "AI phone agents that answer calls, qualify leads, and book appointments, day or night, in a real spoken conversation"
slug: "cushlabs-voice-agent"
category: "AI Automation"
tech_stack:
  - "Vapi"
  - "Claude Sonnet"
  - "Groq Llama 3.1"
  - "Deepgram Nova-2/3"
  - "Cartesia"
  - "Twilio"
  - "Express.js"
  - "Neon PostgreSQL"
  - "Redis"
  - "Google Calendar API"
  - "Docker"
  - "Hetzner VPS"
  - "Caddy"
  - "Sentry"
thumbnail: "/portfolio/voice-cushlabs-thumb.webp"
status: "Production"

problem: "Businesses lose leads to unanswered calls, voicemail black holes, and hold-time abandonment. Hiring receptionists is expensive and still leaves gaps outside business hours. Existing IVR systems frustrate callers with rigid menu trees that never actually solve the problem."
solution: "AI voice agents that handle inbound and outbound calls with natural conversation, qualify leads in real time, book appointments directly into Google Calendar, and answer FAQs — 24/7, designed so callers are not put on hold."
key_features:
  - "5 working demo agents: Clara (lead qualification), James (appointment booking), Sophia (med spa front desk), Mike (home services dispatch), David (real estate outbound setter)"
  - "Outbound calling — David calls prospects, asks qualifying questions and books property tours over Twilio (switched off on the public demo to control cost)"
  - "Real-time Google Calendar integration — checks availability and books confirmed appointments mid-call"
  - "Mock MLS property lookup for real estate demos with 6 NJ listings"
  - "Real-time voice over Vapi WebRTC, with Deepgram speech-to-text and Cartesia text-to-speech"
  - "Webhook-driven function calling for calendar, database, MLS lookup, and CRM operations during live calls"
  - "Session state via Redis for multi-turn conversation context across function calls"
  - "Lead data persisted to Neon PostgreSQL with full call metadata"
  - "Sentry error monitoring with Express error handler and performance tracing"
  - "Content-Security-Policy, HSTS, and full security header hardening"
  - "Startup environment validation with fail-fast on missing critical vars"
  - "28-test suite covering endpoints, auth, webhook routing, and security headers"
  - "Full bilingual EN/ES support across all pages"
metrics:
  - "Spoken conversations you can try in the browser"
  - "5 demo agents (4 inbound, 1 outbound)"
  - "24/7 availability, designed so callers are not put on hold"
  - "Real-time calendar booking mid-conversation"

demo_url: "https://voice.cushlabs.ai"
live_url: "https://voice.cushlabs.ai"

hero_images:
  - src: "/images/portfolio/voice-screen-01.webp"
    alt_en: "Home page at voice.cushlabs.ai with the button that starts a live conversation with Clara, the AI assistant"
    alt_es: "Página principal de voice.cushlabs.ai con el botón para iniciar una conversación en vivo con Clara, la asistente con IA"
  - src: "/images/portfolio/voice-screen-02.webp"
    alt_en: "Demo lineup with Clara for lead qualification, James for appointment booking and Sophia for a med spa front desk"
    alt_es: "Agentes de demostración: Clara para calificar prospectos, James para agendar citas y Sophia para la recepción de un med spa"
  - src: "/images/portfolio/voice-screen-03.webp"
    alt_en: "Mike, the demo dispatcher for plumbing, HVAC, roofing and remodeling companies"
    alt_es: "Mike, el despachador de demostración para empresas de plomería, aire acondicionado, techos y remodelación"
  - src: "/images/portfolio/voice-screen-04.webp"
    alt_en: "Home services page explaining why calls go unanswered while a crew is on a job"
    alt_es: "Página de servicios para el hogar que explica por qué se quedan llamadas sin contestar cuando el equipo está en una obra"
  - src: "/images/portfolio/voice-screen-05.webp"
    alt_en: "David, the outbound real estate demo, with the call form switched off on the public site"
    alt_es: "David, la demostración de llamadas salientes para bienes raíces, con el formulario de llamada desactivado en el sitio público"
  - src: "/images/portfolio/voice-screen-06.webp"
    alt_en: "Services page inviting owners to work out what missed calls cost using their own numbers"
    alt_es: "Página de servicios que invita a calcular, con números propios, cuánto cuestan las llamadas perdidas"
  - src: "/images/portfolio/voice-screen-07.webp"
    alt_en: "The same home page in Spanish"
    alt_es: "La misma página principal en español"
demo_video_url: "/video/voice-cushlabs-brief.mp4"
demo_video_poster: "/video/voice-cushlabs-brief-poster.webp"
tags:
  - "voice-ai"
  - "vapi"
  - "llm"
  - "real-time"
  - "lead-qualification"
  - "appointment-booking"
  - "customer-support"
  - "outbound-calling"
  - "real-estate"
  - "home-services"
date_completed: "2026-03"

# === REPO HEALTH STATUS ===
# Last audited: 2026-04-05
# Standards defined in: operating-system/delivery/repo-health-baseline.md
health_status:
  sentry: "Y"
  testing: "Y"
  ci_cd: "Y"
  health_endpoint: "n/a"
  security_headers: "Y"
  rate_limiting: "n/a"
  env_validation: "-"
  analytics: "DEFERRED"
  structured_logging: "-"
  dependabot: "Y"
  secret_scanning: "Y"
  db_backup: "-"
---

## Overview

The CushLabs AI Voice Agent Platform is a working platform for building conversational AI agents that handle inbound and outbound phone and web calls. Built on the Vapi real-time voice infrastructure, each agent combines an LLM brain (Claude Sonnet or Groq Llama 3.1), speech-to-text (Deepgram Nova-2/3), text-to-speech (Cartesia), and a webhook-driven backend that executes real-world actions — booking calendar appointments, writing lead data to a database, looking up property listings, querying business information — all during a live conversation.

Five demo agents are deployed at voice.cushlabs.ai: Clara handles lead qualification for CushLabs itself, James books executive coaching appointments with real-time Google Calendar integration, Sophia serves as a med spa front desk agent, Mike dispatches home service calls, and David — the platform's first outbound agent — proactively calls real estate prospects via Twilio PSTN to qualify buyers and book property tours.

## The Challenge

- **Lost leads:** Calls that come in after hours, at lunch or all at once often end in voicemail
- **IVR frustration:** Menu trees and hold queues frustrate callers who just want an answer
- **Staffing costs:** One person at the front desk can't also cover nights and weekends
- **No intelligence layer:** Traditional phone systems route calls but cannot qualify, score, or act on the conversation content

## The Solution

**Natural conversation, not menu trees:** Each agent runs a full LLM with a domain-specific system prompt, handling free-form conversation rather than rigid scripted paths.

**Real actions during calls:** Vapi function-calling triggers webhook requests to the Express backend, which executes Google Calendar bookings, database writes, and business logic in real time — the caller hears confirmation within the same conversation.

**Multi-agent architecture:** Each demo agent has its own LLM, voice model, and system prompt optimized for its domain. Clara uses Claude Sonnet for nuanced qualification questions. James uses Groq for quick turn-taking while booking. Sophia uses Claude with a detailed med spa knowledge base. Mike handles home service dispatch with scheduling logic. David makes outbound PSTN calls via Twilio to qualify real estate buyers.

**Inbound + Outbound:** Four agents handle inbound web calls via Vapi Web SDK. David introduces the platform's first outbound calling capability — a server-side endpoint triggers Vapi to call prospects via Twilio PSTN, with mock MLS property lookup and tour booking built into the conversation flow.

**Session persistence:** Redis stores conversation state across multiple function calls within a single session, allowing the agent to reference earlier context when executing later actions.

## Technical Highlights

- **Vapi WebRTC pipeline:** Browser microphone → Deepgram Nova-2/3 STT → LLM (Claude/Groq) → Cartesia TTS → browser speaker
- **Outbound PSTN calling:** Server-side POST /api/outbound-call triggers Vapi to call prospects via Twilio with E.164 validation, per-IP throttling and a global daily spend ceiling. _Built and working; switched off on the public demo since 2026-08-06 as a cost control, so the dial form there is disabled by design rather than broken. Available on request._
- **Webhook function calling:** Vapi triggers POST /api/webhook with structured function call payloads; server routes to calendar, database, MLS lookup, or custom business logic services (8 function handlers)
- **Mock MLS integration:** Property lookup by ID or address for real estate demo with 6 NJ listings
- **Google Calendar OAuth:** Real-time availability checks and event creation with auto-generated Google Meet links during live calls
- **Redis session state:** Maintains conversation context across multiple function calls within a single Vapi session
- **Neon PostgreSQL persistence:** Lead data, call metadata, and booking confirmations stored for CRM integration
- **Full bilingual i18n:** Client-side EN/ES toggle with localStorage persistence, MutationObserver for dynamic Vapi status translation
- **Hetzner VPS deployment:** Dockerized Express + Redis behind Caddy reverse proxy with auto-TLS, deployed via docker-compose
- **Sentry error monitoring:** Production error tracking with Express error handler and 20% performance trace sampling
- **Security hardening:** Content-Security-Policy tuned per-app, HSTS with preload, and startup env validation
- **Test suite:** 28 tests using Node.js built-in test runner covering health, security headers, config, contact form, webhook auth, and all webhook event handlers

## Results

**For the Business:**

- Designed to pick up calls that arrive after hours and save the caller's details
- Can book a qualified caller into the calendar before the call ends
- Takes routine questions and leaves the harder conversations to people

**Technical Demonstration:**

- Real-time voice AI that anyone can test from the browser
- Both inbound (Web SDK) and outbound (Twilio PSTN) calling in a single platform
- Webhook-driven architecture that executes real-world actions during live calls (8 function handlers)
- 5-agent deployment across 5 industries with domain-specific LLM, voice, and system prompt configurations
- Full bilingual EN/ES support with client-side i18n
- Dockerized deployment on Hetzner VPS with Caddy auto-TLS, Sentry monitoring, and 28-test suite
