import type { IncomingMessage, ServerResponse } from 'http';
import {
  GraderHttpError,
  reconstructExamFromImages,
  type ReconstructImagePart,
} from '../lib/grader.js';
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
    res.status(401).json({
      error: 'Sessão expirada ou não autenticada. Conecte sua conta Google para usar a leitura por imagem.',
    });
    return;
  }

  try {
    const body = await readJsonBody<{
      images?: ReconstructImagePart[];
      detectedQrCode?: string | null;
    }>(req);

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
    res.status(200).json(reconstructed);
  } catch (err) {
    console.error('Erro na função Vercel /api/reconstruct-exam:', err);
    if (err instanceof GraderHttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : 'Erro interno ao analisar a imagem.';
    res.status(500).json({ error: `Falha ao ler a prova na imagem: ${message}` });
  }
}
