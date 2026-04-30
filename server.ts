import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import axios from 'axios';
import ffmpeg from 'fluent-ffmpeg';
import os from 'os';
import { v4 as uuidv4 } from 'uuid';
import archiver from 'archiver';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FREE_MODE = true;

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '50mb' }));

  // AI Proxy: Generate Images (Leonardo)
  app.post('/api/ai/images', async (req, res) => {
    const { prompt, negativePrompt, width, height, num_images } = req.body;
    
    const leonardoKey = process.env.LEONARDO_API_KEY || process.env.VITE_LEONARDO_API_KEY;
    
    if (!leonardoKey || leonardoKey === "YOUR_LEONARDO_API_KEY") {
      console.warn('[Free Mode] Leonardo API Key missing or placeholder. Returning Unsplash placeholders.');
      const placeholders = Array.from({ length: num_images || 1 }).map((_, i) => ({
        url: `https://images.unsplash.com/photo-${1500000000000 + Math.floor(Math.random() * 1000000)}?w=${width || 720}&h=${height || 1280}&fit=crop&q=80`
      }));
      return res.json({ images: placeholders });
    }

    try {
      // Step 1: Create generation
      const genResponse = await axios.post(
        'https://cloud.leonardo.ai/api/rest/v1/generations',
        {
          prompt,
          negative_prompt: negativePrompt,
          width,
          height,
          num_images,
          modelId: "b24e0da2-46a2-4fd3-bc99-24b9e28f000b", // Kino XL
          alchemy: true,
          photoReal: true,
          presetStyle: "CINEMATIC"
        },
        { headers: { Authorization: `Bearer ${leonardoKey}`, 'Content-Type': 'application/json' } }
      );

      const generationId = genResponse.data.sdGenerationJob.generationId;
      
      // Step 2: Poll for results
      let images: any[] = [];
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 3000));
        const statusResponse = await axios.get(
          `https://cloud.leonardo.ai/api/rest/v1/generations/${generationId}`,
          { headers: { Authorization: `Bearer ${leonardoKey}` } }
        );
        const gen = statusResponse.data.generations_by_pk;
        if (gen.status === 'COMPLETE') {
          images = gen.generated_images;
          break;
        }
      }
      res.json({ images });
    } catch (error: any) {
      const errorData = error.response?.data || { error: { message: error.message } };
      console.error('Leonardo Error:', JSON.stringify(errorData, null, 2));
      
      // fallback even on error
      const placeholders = Array.from({ length: num_images || 1 }).map((_, i) => ({
        url: `https://images.unsplash.com/photo-${1500000000000 + Math.floor(Math.random() * 1000000)}?w=${width || 720}&h=${height || 1280}&fit=crop&q=80`
      }));
      res.json({ images: placeholders });
    }
  });

  // AI Proxy: Generate Script (Gemini)
  app.post('/api/ai/script', async (req, res) => {
    const { prompt } = req.body;
    const geminiKey = process.env.GEMINI_API_KEY;

    if (!geminiKey || geminiKey === "YOUR_GEMINI_API_KEY") {
      console.warn('[Free Mode] Gemini API Key missing or placeholder. Returning 404.');
      return res.status(404).json({ error: 'Gemini disabled' });
    }

    try {
      const response = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${geminiKey}`,
        {
          contents: [{ parts: [{ text: prompt }] }]
        },
        { headers: { 'Content-Type': 'application/json' } }
      );
      
      const text = response.data.candidates?.[0]?.content?.parts?.[0]?.text || "";
      res.json({ text });
    } catch (error: any) {
      console.error('Gemini Error:', error.message);
      res.status(500).json({ error: 'Failed to generate script' });
    }
  });

  // AI Proxy: Generate Voice (ElevenLabs)
  app.post('/api/ai/voice', async (req, res) => {
    const { text, voiceId } = req.body;
    const elevenKey = process.env.ELEVENLABS_API_KEY || process.env.VITE_ELEVENLABS_API_KEY;

    if (!elevenKey || elevenKey === "YOUR_ELEVENLABS_API_KEY") {
      console.warn('[Free Mode] ElevenLabs API Key missing or placeholder. Skipping voice proxy.');
      return res.status(404).json({ error: 'Voice generation disabled (No API Key)' });
    }

    try {
      const response = await axios.post(
        `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
        {
          text,
          model_id: "eleven_multilingual_v2",
          voice_settings: { stability: 0.5, similarity_boost: 0.75 }
        },
        {
          headers: { 'xi-api-key': elevenKey, 'Content-Type': 'application/json' },
          responseType: 'arraybuffer'
        }
      );
      
      res.set('Content-Type', 'audio/mpeg');
      res.send(Buffer.from(response.data));
    } catch (error: any) {
      console.error('ElevenLabs Error:', error.message);
      res.status(500).json({ error: 'Failed to generate voice', details: error.message });
    }
  });

  const jobs = new Map<string, { status: string, progress: number, outputPath?: string, error?: string }>();
  const renderQueue: { jobId: string, data: any }[] = [];
  let isProcessing = false;

  // Checkout API (Simulation for SaaS)
  app.post('/api/checkout', async (req, res) => {
    const { plan, userId } = req.body;
    
    // In a production app, you would integrate Stripe/MercadoPago here.
    // For this simulation/demo:
    console.log(`[SaaS] User ${userId} requested plan upgrade to: ${plan}`);
    
    res.json({ 
      url: `https://viralflow.ai/checkout/${plan}?userId=${userId}`, 
      sessionId: `sim_${uuidv4()}` 
    });
  });

  // Background Cleanup Task (Simulated every 1 hour)
  const cleanupOldJobs = () => {
    const now = Date.now();
    const expiration = 60 * 60 * 1000; // 1 hour
    
    for (const [jobId, job] of jobs.entries()) {
      if (job.status === 'completed' || job.status === 'failed') {
        const tempDir = path.join(os.tmpdir(), `video-render-${jobId}`);
        // If we tracked creation time we would check it here.
        // For now, we rely on the per-job timeout in processQueue.
      }
    }
  };
  setInterval(cleanupOldJobs, 60 * 60 * 1000);

  // API Route for Video Rendering (Enqueue)
  app.post('/api/render', async (req, res) => {
    const { scenes } = req.body;
    if (!scenes) {
      return res.status(400).json({ error: 'Missing required parameters (scenes)' });
    }
    const jobId = uuidv4();
    jobs.set(jobId, { status: 'queued', progress: 0 });
    renderQueue.push({ jobId, data: req.body });
    processQueue();
    res.json({ jobId });
  });

  // API Route for Status Polling
  app.get('/api/render/status/:jobId', (req, res) => {
    const job = jobs.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json(job);
  });

  // API Route for Final Download
  app.get('/api/render/download/:jobId', (req, res) => {
    const job = jobs.get(req.params.jobId);
    if (!job || job.status !== 'completed' || !job.outputPath) {
      return res.status(404).json({ error: 'File not ready or job not found' });
    }
    res.sendFile(job.outputPath);
  });

  async function processQueue() {
    if (isProcessing || renderQueue.length === 0) return;
    
    isProcessing = true;
    const { jobId, data } = renderQueue.shift()!;
    const job = jobs.get(jobId)!;
    job.status = 'processing';
    
    const tempDir = path.join(os.tmpdir(), `video-render-${jobId}`);
    
    try {
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
      }

      console.log(`[Job ${jobId}] Starting render...`);
      const { scenes, audioUrl, images, format, backgroundMusicUrl, backgroundMusicVolume } = data;
      const isVertical = format === '9:16';
      const width = isVertical ? 720 : 1280;
      const height = isVertical ? 1280 : 720;

      const narrationPath = audioUrl ? path.join(tempDir, 'narration.mp3') : null;
      const bgMusicPath = backgroundMusicUrl ? path.join(tempDir, 'bg.mp3') : null;
      const outputPath = path.join(tempDir, 'output.mp4');

      if (audioUrl && narrationPath) {
        await downloadFile(audioUrl, narrationPath);
      }
      if (backgroundMusicUrl && bgMusicPath) {
        await downloadFile(backgroundMusicUrl, bgMusicPath);
      }

      job.progress = 10;
      
      const sceneFiles: string[] = [];
      for (let i = 0; i < scenes.length; i++) {
        const scene = scenes[i];
        const dur = scene.duration || 5;
        const scenePath = path.join(tempDir, `scene_${scene.number}.mp4`);
        const sceneSourceUrl = scene.videoUrl || images[scene.number];
        
        const ext = scene.videoUrl ? 'mp4' : 'jpg';
        const rawPath = path.join(tempDir, `raw_${scene.number}.${ext}`);

        try {
          if (sceneSourceUrl && !sceneSourceUrl.startsWith('blob:')) {
            await downloadFile(sceneSourceUrl, rawPath);
          } else {
            throw new Error("Missing or invalid source URL");
          }
        } catch (err) {
          console.warn(`[Job ${jobId}] Failed to download scene ${scene.number}, using fallback.`);
          // If it fails, use a colored canvas or local placeholder
          // For now, let's just create a blank color frame using ffmpeg if we can't download
          await new Promise<void>((resolve, reject) => {
            ffmpeg()
              .input(`color=c=black:s=${width}x${height}`)
              .inputOptions(['-f lavfi'])
              .outputOptions(['-t', '0.1'])
              .on('end', () => resolve())
              .on('error', (e) => reject(e))
              .save(rawPath);
          });
        }

        await new Promise<void>((resolve, reject) => {
          let command = ffmpeg(rawPath);
          if (ext === 'jpg') {
            command = command.inputOptions(['-loop 1']);
            // Simple slow zoom effect + Subtitles (drawtext)
            // Note: zoompan requires fixed output size 's' to avoid distortion
            const zoomFilter = `zoompan=z='min(zoom+0.0008,1.5)':d=${dur * 25}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=25`;

            
            // More robust subtitles with background box and better positioning
            // We use drawtext. For wrapping, we'll use a simple split logic on the frontend or backend
            
            const splitText = (text, maxLen = 40) => {
              const words = text.split(' ');
              let lines = [];
              let currentLine = "";
              words.forEach(w => {
                if ((currentLine + w).length > maxLen) {
                  lines.push(currentLine.trim());
                  currentLine = w + " ";
                } else {
                  currentLine += w + " ";
                }
              });
              lines.push(currentLine.trim());
              return lines.join('\n');
            };

            const wrappedText = splitText(scene.text || "");
            const escapedText = wrappedText.replace(/'/g, "'\\\\''").replace(/:/g, "\\:").replace(/%/g, "\\%");
            
            // Subtitle parameters
            const fontSize = isVertical ? 48 : 36;
            const fontColor = 'white';
            const boxColor = 'black@0.6';
            const boxBorder = 10;
            
            const textFilter = `drawtext=text='${escapedText}':fontcolor=${fontColor}:fontsize=${fontSize}:x=(w-text_w)/2:y=h-300:box=1:boxcolor=${boxColor}:boxborderw=${boxBorder}:borderw=2:bordercolor=black:shadowcolor=black:shadowx=2:shadowy=2:line_spacing=5`;
            
            command = command.videoFilters([zoomFilter, textFilter]);
          } else {
            // For videos, just resize and add subtitles
            const splitText = (text, maxLen = 40) => {
              const words = text.split(' ');
              let lines = [];
              let currentLine = "";
              words.forEach(w => {
                if ((currentLine + w).length > maxLen) {
                  lines.push(currentLine.trim());
                  currentLine = w + " ";
                } else {
                  currentLine += w + " ";
                }
              });
              lines.push(currentLine.trim());
              return lines.join('\n');
            };

            const wrappedText = splitText(scene.text || "");
            const escapedText = wrappedText.replace(/'/g, "'\\\\''").replace(/:/g, "\\:").replace(/%/g, "\\%");
            const fontSize = isVertical ? 48 : 36;
            
            command = command.videoFilters([
              `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
              `drawtext=text='${escapedText}':fontcolor=white:fontsize=${fontSize}:x=(w-text_w)/2:y=h-300:box=1:boxcolor=black@0.6:boxborderw=10:borderw=2:bordercolor=black:shadowcolor=black:shadowx=2:shadowy=2:line_spacing=5`
            ]);
          }

          command
            .size(`${width}x${height}`)
            .aspect(`${width}:${height}`)
            .videoCodec('libx264')
            .outputOptions(['-preset ultrafast', '-pix_fmt yuv420p', '-t', dur.toString()])
            .on('end', () => resolve())
            .on('error', (err) => reject(err))
            .save(scenePath);
        });
        sceneFiles.push(scenePath);
        job.progress = 10 + Math.round((i / (scenes.length || 1)) * 60);
      }

      const listPath = path.join(tempDir, 'list.txt');
      fs.writeFileSync(listPath, sceneFiles.map(f => `file '${f}'`).join('\n'));
      const combinedVideoPath = path.join(tempDir, 'combined.mp4');
      
      await new Promise<void>((resolve, reject) => {
        ffmpeg().input(listPath).inputOptions(['-f concat', '-safe 0']).videoCodec('copy').on('end', () => resolve()).on('error', (err) => reject(err)).save(combinedVideoPath);
      });

      job.progress = 80;

      const volumeScale = (backgroundMusicVolume || 15) / 100;
      await new Promise<void>((resolve, reject) => {
        let command = ffmpeg().input(combinedVideoPath);
        
        if (narrationPath) {
          command = command.input(narrationPath);
        }

        if (bgMusicPath) {
          command = command.input(bgMusicPath);
        }

        if (narrationPath && bgMusicPath) {
          command = command.complexFilter([
            `[2:a]volume=${volumeScale}[bg]`, 
            `[1:a][bg]amix=inputs=2:duration=first[a]`
          ]);
        } else if (narrationPath) {
          command = command.complexFilter([`[1:a]acopy[a]`]);
        } else if (bgMusicPath) {
          command = command.complexFilter([`[1:a]volume=${volumeScale}[a]`]);
        } else {
          // If no audio at all, we might need a silent track or just map 0:v
        }

        const outputOptions = ['-map 0:v'];
        if (narrationPath || bgMusicPath) {
          outputOptions.push('-map [a]', '-c:a aac', '-shortest');
        }
        outputOptions.push('-c:v copy');

        command
          .outputOptions(outputOptions)
          .on('end', () => resolve())
          .on('error', (err) => reject(err))
          .save(outputPath);
      });

      job.status = 'completed';
      job.progress = 100;
      job.outputPath = outputPath;
      
    } catch (error: any) {
      console.error(`[Job ${jobId}] Error:`, error);
      job.status = 'failed';
      job.error = error.message;
    } finally {
      isProcessing = false;
      // Auto-cleanup after 30 minutes
      setTimeout(() => {
        try {
          if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true });
          jobs.delete(jobId);
        } catch (e) {}
      }, 30 * 60 * 1000);
      
      processQueue(); // Next one
    }
  }

  app.post('/api/upload', express.raw({ type: 'audio/*', limit: '10mb' }), (req, res) => {
    const fileId = uuidv4();
    const fileName = `upload-${fileId}.mp3`;
    const filePath = path.join(os.tmpdir(), fileName);
    
    fs.writeFileSync(filePath, req.body);
    
    // We'll return a path that the downloadFile helper can "simulate" or just a flag
    // Actually, let's just use a simple static server for the tmp dir or similar.
    // Simpler: reuse the render folder structure or just return the path for internal use if possible.
    // For this context, we need a URL that the server can "download".
    // Let's use a special protocol like 'internal://' or just return the jobId.
    res.json({ url: `internal://${filePath}` });
  });

  app.get('/api/export-project', (req, res) => {
    try {
      res.attachment('viralflow-full-project.zip');
      const archive = archiver('zip', { zlib: { level: 9 } });

      archive.on('error', (err) => {
        console.error('Archiver error:', err);
        if (!res.headersSent) {
          res.status(500).send({ error: err.message });
        }
      });

      archive.pipe(res);

      // Exclude build artifacts and node_modules
      archive.glob('**/*', {
        cwd: process.cwd(),
        ignore: [
          'node_modules/**',
          'dist/**',
          '.git/**',
          'viralflow-full-project.zip',
          'tmp/**',
          '.vite/**',
          '.next/**',
          '.cache/**',
          'build/**'
        ],
        dot: true // Include hidden files like .env.example
      });

      archive.finalize();
    } catch (error: any) {
      console.error('Export Project Error:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to export project' });
      }
    }
  });

  // Helper function to download files
  async function downloadFile(url: string, dest: string) {
    if (url.startsWith('internal://')) {
      const srcPath = url.replace('internal://', '');
      fs.copyFileSync(srcPath, dest);
      return;
    }
    const response = await axios({
      method: 'GET',
      url: url,
      responseType: 'stream',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
      }
    });
    const writer = fs.createWriteStream(dest);
    response.data.pipe(writer);
    return new Promise<void>((resolve, reject) => {
      writer.on('finish', () => resolve());
      writer.on('error', (err) => reject(err));
    });
  }

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
