# ViralFlow SaaS Studio 🚀

Professional AI Video Generator with SaaS capabilities.

## 🌟 Features
- **AI Roteiro (Gemini)**: Instant viral scripts.
- **AI Voz (ElevenLabs)**: Natural narration.
- **AI Imagens (Leonardo/Unsplash)**: Cinematic visuals.
- **FFmpeg Integration**: Real video assembly on the server.
- **SaaS Layout**: Checkout flow and quota management ready.

## 🛠️ Deployment (Render)

This project is pre-configured for **Render**.

1. **GitHub**: Push this project to a private repo.
2. **Render Dashboard**: Create a new **Web Service**.
3. **Configuration**:
   - Runtime: `Docker` (or Node, but Docker handles FFmpeg perfectly).
   - If using Docker, just point to the root.
   - If using Node, set:
     - Build Command: `npm install && npm run build`
     - Start Command: `npm start`
4. **Env Vars**: Add your keys from `.env.example`.

## 📦 Local Setup

```bash
npm install
npm run dev
```

## 📜 License
MIT
