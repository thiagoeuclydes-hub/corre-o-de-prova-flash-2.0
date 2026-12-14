import type { IncomingMessage, ServerResponse } from 'http';
import { gradeAnswerSheet, GraderHttpError, type QuestionInput } from '../lib/grader.js';
import { verifyRequestAuth } from '../lib/auth.js';
import { readJsonBody } from '../lib/api-utils.js';

interface VercelRequest extends IncomingMessage {
  body?: unknown;
}

interface VercelResponse extends ServerResponse {
  status: (code: number) => VercelResponse;
  json: (data: unknown) => void;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const session = await verifyRequestAuth(req.headers.authorization);
  if (!session.valid) {
    res.status(401).json({ error: 'Sessão expirada ou não autenticada. Conecte sua conta Google para corrigir.' });
    return;
  }

  try {
    const body = await readJsonBody<{
      imageBase64?: string;
      mimeType?: string;
      questions?: QuestionInput[];
    }>(req);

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
    res.status(200).json(parsed);
  } catch (err) {
    console.error('Erro na função Vercel /api/grade:', err);
    if (err instanceof GraderHttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : 'Erro interno ao processar a imagem.';
    res.status(500).json({ error: `Falha na leitura óptica: ${message}` });
  }
}
