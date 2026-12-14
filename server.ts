import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  gradeAnswerSheet,
  GraderHttpError,
  reconstructExamFromImages,
  type QuestionInput,
  type ReconstructImagePart,
} from './lib/grader.ts';
import {
  claimFirstAdmin,
  getAuthStatus,
  verifyLogin,
  verifyRequestAuth,
} from './lib/auth.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '10mb' }));

interface GradeRequestBody {
  imageBase64: string;
  mimeType: string;
  questions: QuestionInput[];
}

app.get('/api/auth/status', (_req, res) => {
  res.json(getAuthStatus());
});

app.post('/api/auth/setup', (req, res) => {
  const { username, password } = (req.body || {}) as {
    username?: string;
    password?: string;
  };
  if (typeof username !== 'string' || typeof password !== 'string') {
    res.status(400).json({ error: 'Informe usuário e senha.' });
    return;
  }

  const result = claimFirstAdmin(username, password);
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }

  res.json({ token: result.token, username: result.username });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = (req.body || {}) as {
    username?: string;
    password?: string;
  };
  if (typeof username !== 'string' || typeof password !== 'string') {
    res.status(400).json({ error: 'Informe usuário e senha.' });
    return;
  }

  const clientIp = req.ip || 'unknown';
  const result = verifyLogin(username, password, clientIp);
  if (!result.ok) {
    res.status(result.status || 401).json({ error: result.error });
    return;
  }

  res.json({ token: result.token, username: result.username });
});

app.post('/api/grade', async (req, res) => {
  const session = await verifyRequestAuth(req.headers.authorization);
  if (!session.valid) {
    res.status(401).json({ error: 'Sessão expirada ou não autenticada. Conecte sua conta Google para corrigir.' });
    return;
  }

  try {
    const body = req.body as Partial<GradeRequestBody>;
    if (!body?.imageBase64 || typeof body.imageBase64 !== 'string') {
      res.status(400).json({ error: 'Imagem do cartão-resposta não enviada.' });
      return;
    }

    if (!Array.isArray(body.questions) || body.questions.length === 0 || body.questions.length > 30) {
      res.status(400).json({ error: 'Lista de questões inválida (deve ter entre 1 e 30 questões).' });
      return;
    }

    const parsed = await gradeAnswerSheet({
      imageBase64: body.imageBase64,
      mimeType: body.mimeType,
      questions: body.questions,
    });
    res.json(parsed);
  } catch (err) {
    console.error('Erro na rota /api/grade:', err);
    if (err instanceof GraderHttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : 'Erro interno ao processar a imagem.';
    res.status(500).json({ error: `Falha na leitura óptica: ${message}` });
  }
});

app.post('/api/reconstruct-exam', async (req, res) => {
  const session = await verifyRequestAuth(req.headers.authorization);
  if (!session.valid) {
    res.status(401).json({
      error: 'Sessão expirada ou não autenticada. Conecte sua conta Google para usar a leitura por imagem.',
    });
    return;
  }

  try {
    const body = (req.body || {}) as {
      images?: ReconstructImagePart[];
      detectedQrCode?: string | null;
    };

    const validImages = Array.isArray(body?.images)
      ? body.images.filter(
          (img) => img && typeof img.imageBase64 === 'string' && img.imageBase64.length > 0
        )
      : [];

    if (validImages.length === 0 || validImages.length > 3) {
      res.status(400).json({ error: 'Envie entre 1 e 3 imagens nítidas da prova ou gabarito.' });
      return;
    }

    const reconstructed = await reconstructExamFromImages({
      images: validImages,
      detectedQrCode: typeof body.detectedQrCode === 'string' ? body.detectedQrCode : null,
    });
    res.json(reconstructed);
  } catch (err) {
    console.error('Erro na rota /api/reconstruct-exam:', err);
    if (err instanceof GraderHttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : 'Erro interno ao analisar a imagem.';
    res.status(500).json({ error: `Falha ao ler a prova na imagem: ${message}` });
  }
});

async function startServer() {
  const PORT = 3000;

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
