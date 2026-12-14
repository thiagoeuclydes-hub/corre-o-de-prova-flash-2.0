import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

export interface QuestionInput {
  num: number;
  type: 'objective' | 'open';
  answer?: string;
  expectedAnswer?: string;
}

export interface GradeInput {
  imageBase64: string;
  mimeType?: string;
  questions: QuestionInput[];
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const PRIMARY_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODEL = 'gemini-3.5-flash-lite';

export class GraderHttpError extends Error {
  status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.name = 'GraderHttpError';
    this.status = status;
  }
}

function getErrorText(err: unknown): string {
  return err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
}

function isQuotaExhaustedError(err: unknown): boolean {
  const msg = getErrorText(err);
  return (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota exceeded') ||
    msg.includes('rate limit')
  );
}

function isDailyQuotaError(err: unknown): boolean {
  const msg = getErrorText(err);
  return (
    msg.includes('perday') ||
    msg.includes('generaterequestsperday') ||
    msg.includes('free_tier_requests') ||
    msg.includes('limit: 20')
  );
}

function isAuthOrKeyError(err: unknown): boolean {
  const msg = getErrorText(err);
  return (
    msg.includes('api_key') ||
    msg.includes('permission_denied') ||
    msg.includes('api key not valid') ||
    msg.includes('403')
  );
}

function isRetryableError(err: unknown): boolean {
  if (isAuthOrKeyError(err) || isDailyQuotaError(err)) {
    return false;
  }
  const msg = getErrorText(err);
  if (msg.includes('invalid') || msg.includes('400') || msg.includes('401')) {
    return false;
  }
  return true;
}

async function callGeminiWithBackoff<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries && isRetryableError(err)) {
        const delay = 500 * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delay));
      } else {
        break;
      }
    }
  }
  throw lastError;
}

async function generateWithModelFallback<T>(
  runForModel: (model: string, thinkingLevel: ThinkingLevel) => Promise<T>,
  primaryThinking: ThinkingLevel
): Promise<T> {
  try {
    return await callGeminiWithBackoff(() => runForModel(PRIMARY_MODEL, primaryThinking), 1);
  } catch (primaryErr) {
    if (isAuthOrKeyError(primaryErr)) {
      throw new GraderHttpError(
        'Chave GEMINI_API_KEY inválida ou sem permissão. Verifique a chave nas Configurações (Secrets) do AI Studio ou Environment Variables da Vercel.',
        403
      );
    }

    if (isQuotaExhaustedError(primaryErr)) {
      try {
        return await callGeminiWithBackoff(
          () => runForModel(FALLBACK_MODEL, ThinkingLevel.MINIMAL),
          1
        );
      } catch (fallbackErr) {
        if (isQuotaExhaustedError(fallbackErr)) {
          throw new GraderHttpError(
            'Limite diário gratuito da IA atingido (cota de 20 requisições/dia no modelo principal e cota reserva esgotadas). Aguarde a renovação da cota ou selecione uma chave de API com faturamento ativo em Configurações > Secrets.',
            429
          );
        }
        if (isAuthOrKeyError(fallbackErr)) {
          throw new GraderHttpError(
            'Chave GEMINI_API_KEY inválida ou sem permissão. Verifique em Configurações > Secrets.',
            403
          );
        }
        throw fallbackErr;
      }
    }

    throw primaryErr;
  }
}

export async function gradeAnswerSheet(input: GradeInput) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error(
      'Chave GEMINI_API_KEY não configurada no servidor (Secrets ou Environment Variables da Vercel).'
    );
  }

  const mimeType =
    typeof input.mimeType === 'string' && input.mimeType.startsWith('image/')
      ? input.mimeType
      : 'image/jpeg';

  const hasOpen = input.questions.some((q) => q.type === 'open');
  const questionsSpec = hasOpen
    ? input.questions
        .map((q) =>
          q.type === 'open'
            ? `Q${q.num}: ABERTA (gabarito: "${(q.expectedAnswer || '').trim().slice(0, 64)}")`
            : `Q${q.num}: OBJETIVA`
        )
        .join('\n')
    : `Q1 até Q${input.questions.length}: todas OBJETIVAS (bolinhas A, B, C, D, E).`;

  const prompt = hasOpen
    ? `Leitor OMR e avaliador escolar de alta precisão para "Folha de Respostas Oficial".
Leia:
1. "studentName": 16 caixas "NOME DO ALUNO" em maiúsculas ("" se vazio).
2. "studentCode": 4 caixas "Nº / Matrícula" (apenas dígitos, "" se vazio).
3. "answers" para cada questão:
${questionsSpec}

Regras:
- OBJETIVA: retorne "opt" ("A"|"B"|"C"|"D"|"E" ou "" se em branco/marcação dupla). Só preencha "note" se em branco ou dupla.
- ABERTA: leia as 32 caixas em "txt" (maiúsculas, máx 32 chars), compare com o gabarito esperado (aceite erros leves de ortografia/OCR) e retorne "sc" (1, 0.5 ou 0) e "note" curto em português.`
    : `Leitor OMR de alta velocidade e precisão para "Folha de Respostas Oficial".
Leia:
1. "studentName": 16 caixas "NOME DO ALUNO" em maiúsculas ("" se vazio).
2. "studentCode": 4 caixas "Nº / Matrícula" (apenas dígitos, "" se vazio).
3. "answers" para ${questionsSpec}

Regras OBJETIVAS (seja direto e conciso):
- Para cada questão n, identifique a bolinha (A, B, C, D ou E) mais escura/preenchida ou marcada com X e retorne em "opt".
- Se duas ou mais bolinhas estiverem marcadas sem rasura óbvia, ou nenhuma marcada, retorne "opt": "" e "note": "Marcação dupla" ou "Em branco". Caso contrário, omita "note".`;

  const answerItemProperties: Record<string, { type: Type }> = hasOpen
    ? {
        n: { type: Type.INTEGER },
        opt: { type: Type.STRING },
        txt: { type: Type.STRING },
        sc: { type: Type.NUMBER },
        note: { type: Type.STRING },
      }
    : {
        n: { type: Type.INTEGER },
        opt: { type: Type.STRING },
        note: { type: Type.STRING },
      };

  const response = await generateWithModelFallback(
    (model, thinkingLevel) =>
      ai.models.generateContent({
        model,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: input.imageBase64,
              },
            },
            { text: prompt },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              studentName: { type: Type.STRING },
              studentCode: { type: Type.STRING },
              answers: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: answerItemProperties,
                  required: ['n'],
                },
              },
            },
            required: ['studentName', 'answers'],
          },
        },
      }),
    ThinkingLevel.LOW
  );

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('A IA retornou uma resposta vazia. Tente fotografar novamente com mais luz.');
  }

  return JSON.parse(rawText);
}

export interface ReconstructImagePart {
  imageBase64: string;
  mimeType?: string;
}

export interface ReconstructExamInput {
  images: ReconstructImagePart[];
  detectedQrCode?: string | null;
}

export interface ReconstructedQuestionOutput {
  num: number;
  type: 'objective' | 'open';
  answer?: string;
  expectedAnswer?: string;
}

export interface ReconstructedExamOutput {
  examCode: string;
  title: string;
  subject: string;
  studentClass: string;
  totalScore: number;
  detectedAnswerKey: boolean;
  summaryNote: string;
  questions: ReconstructedQuestionOutput[];
}

export async function reconstructExamFromImages(
  input: ReconstructExamInput
): Promise<ReconstructedExamOutput> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error(
      'Chave GEMINI_API_KEY não configurada no servidor (Secrets ou Environment Variables da Vercel).'
    );
  }

  const imageParts = input.images.slice(0, 3).map((img) => ({
    inlineData: {
      mimeType:
        typeof img.mimeType === 'string' && img.mimeType.startsWith('image/')
          ? img.mimeType
          : 'image/jpeg',
      data: img.imageBase64,
    },
  }));

  const qrHint = input.detectedQrCode
    ? `Nota técnica: O leitor de QR Code já decodificou o código "${input.detectedQrCode}" na imagem.`
    : '';

  const prompt = `Você é um especialista em leitura de provas e cartões-resposta do sistema "ProvaFlash" (Folha de Respostas Oficial A5).
O professor apagou uma prova sem querer e enviou 1 a 3 imagens (pode ser a foto/print do cartão-resposta impresso com QR Code, um gabarito marcado ou anotado, ou ambos juntos) para reconstruir exatamente a avaliação.

${qrHint}

Analise todas as imagens com máxima atenção e extraia:
1. "examCode": Código da prova impresso perto de "CÓD:" (geralmente no formato PRV-XXXXX) ou no QR Code. Se já informado acima ou visível, retorne exatamente esse código em maiúsculas. Se não houver código visível, retorne "".
2. "title": Título principal da prova no cabeçalho (ex: "AVALIAÇÃO BIMESTRAL"). Se não houver, retorne "Prova Recuperada".
3. "subject": Nome da disciplina após "Disciplina:" (ou deduzida do cabeçalho). Se não visível, retorne "Geral".
4. "studentClass": Nome da turma após "Turma:" (se não estiver em branco com traços "______"). Se estiver em branco ou não visível, retorne "Turma A".
5. "totalScore": Valor total/nota máxima se aparecer na imagem (entre 1 e 100). Se não aparecer, retorne 10.
6. "questions": Liste TODAS as questões visíveis em ordem numérica (de 1 até o total, máximo 30):
   - "num": Número inteiro da questão (1, 2, 3...).
   - "type": "objective" se for questão de bolinhas (A, B, C, D, E) ou lista de letras; "open" se for questão aberta (grade de 32 quadrículos ou resposta escrita).
   - "answer": Para "objective", se houver marcação no cartão-resposta OU lista de gabarito visível (ex: 01-A, 1. C, bolinha pintada/circulada/com X), retorne a letra exata ("A", "B", "C", "D" ou "E"). Se o cartão estiver em branco sem marcações de gabarito, retorne "".
   - "expectedAnswer": Para "open", se houver resposta esperada escrita/impressa no gabarito, retorne em MAIÚSCULAS (máximo 32 caracteres). Caso contrário, retorne "".
7. "detectedAnswerKey": true se você encontrou respostas do gabarito visíveis nas imagens; false se apenas a estrutura/layout em branco foi encontrada.
8. "summaryNote": Uma frase curta e amigável em português explicando o que foi lido (ex: "Identifiquei o código PRV-XXXX, título, 10 questões objetivas e todas as respostas marcadas." ou "Identifiquei a prova com 10 questões objetivas, mas o cartão está em branco — basta marcar as letras corretas abaixo.").`;

  const response = await generateWithModelFallback(
    (model, thinkingLevel) =>
      ai.models.generateContent({
        model,
        contents: {
          parts: [...imageParts, { text: prompt }],
        },
        config: {
          thinkingConfig: { thinkingLevel },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              examCode: { type: Type.STRING },
              title: { type: Type.STRING },
              subject: { type: Type.STRING },
              studentClass: { type: Type.STRING },
              totalScore: { type: Type.NUMBER },
              detectedAnswerKey: { type: Type.BOOLEAN },
              summaryNote: { type: Type.STRING },
              questions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    num: { type: Type.INTEGER },
                    type: { type: Type.STRING },
                    answer: { type: Type.STRING },
                    expectedAnswer: { type: Type.STRING },
                  },
                  required: ['num', 'type'],
                },
              },
            },
            required: ['title', 'questions'],
          },
        },
      }),
    ThinkingLevel.MEDIUM
  );

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('A IA não conseguiu ler os dados da imagem. Tente uma foto mais nítida.');
  }

  return JSON.parse(rawText) as ReconstructedExamOutput;
}
