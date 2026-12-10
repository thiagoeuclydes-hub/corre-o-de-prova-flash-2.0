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

async function callGeminiWithBackoff<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        const delay = 600 * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  throw lastError;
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

  const questionsSpec = input.questions
    .map((q) => {
      if (q.type === 'open') {
        const expected = (q.expectedAnswer || '').trim().slice(0, 64);
        return `Q${q.num}: ABERTA (gabarito esperado: "${expected}")`;
      }
      return `Q${q.num}: OBJETIVA (opções A, B, C, D, E)`;
    })
    .join('\n');

  const prompt = `Você é um leitor óptico (OMR) e avaliador escolar de altíssima precisão analisando a foto de uma "Folha de Respostas Oficial".

Extraia os campos com máxima fidelidade visual:
1. "studentName": Leia as 16 caixas individuais do campo "NOME DO ALUNO" (letras maiúsculas de fôrma). Reconstrua o nome completo de forma limpa. Se ilegível ou vazio, retorne "".
2. "studentCode": Leia as 4 caixas do campo "Nº / Matrícula" (apenas dígitos). Se vazio, retorne "".
3. "answers": Para CADA questão listada abaixo, inspecione cuidadosamente a linha correspondente na folha:
${questionsSpec}

Regras rigorosas para OBJETIVA:
- Verifique qual bolinha (A, B, C, D ou E) está preenchida/pintada mais escura ou marcada com X claro.
- Se duas ou mais bolinhas estiverem igualmente marcadas sem rasura óbvia, ou se nenhuma estiver marcada, retorne "opt": "" (em branco/anulada) e indique em "note" (ex: "Marcação dupla" ou "Em branco").
- Caso contrário, retorne "opt" com a letra exata ("A", "B", "C", "D" ou "E") e "note": "".

Regras rigorosas para ABERTA:
- Leia as 32 caixas (2 linhas x 16 quadrículos) da questão correspondente em letras maiúsculas e retorne em "txt" (máximo 32 caracteres).
- Compare "txt" com o gabarito esperado considerando erros leves de ortografia/OCR: retorne "sc" = 1 (correto), 0.5 (parcialmente correto) ou 0 (incorreto/em branco), e uma explicação curta em "note" em português.`;

  const response = await callGeminiWithBackoff(() =>
    ai.models.generateContent({
      model: 'gemini-4-hydrogen',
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
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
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
                properties: {
                  n: { type: Type.INTEGER },
                  opt: { type: Type.STRING },
                  txt: { type: Type.STRING },
                  sc: { type: Type.NUMBER },
                  note: { type: Type.STRING },
                },
                required: ['n'],
              },
            },
          },
          required: ['studentName', 'answers'],
        },
      },
    })
  );

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('A IA retornou uma resposta vazia. Tente fotografar novamente com mais luz.');
  }

  return JSON.parse(rawText);
}
