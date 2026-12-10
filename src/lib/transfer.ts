import type { Exam } from '../types';

const TRANSFER_PREFIX = 'FLASHPROVA:';

export function encodeExamPayload(exam: Exam): string {
  const compact = {
    id: exam.id,
    title: exam.title,
    subject: exam.subject,
    studentClass: exam.studentClass,
    totalScore: exam.totalScore,
    questions: exam.questions,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(compact));
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary);
}

export function encodeExamTransferCode(exam: Exam): string {
  return `${TRANSFER_PREFIX}${encodeExamPayload(exam)}`;
}

export function decodeExamTransferInput(rawInput: string): Exam | null {
  try {
    let encoded = rawInput.trim();
    if (!encoded) return null;

    if (encoded.includes('#import=')) {
      const idx = encoded.indexOf('#import=');
      encoded = decodeURIComponent(encoded.slice(idx + '#import='.length));
    } else if (encoded.startsWith(TRANSFER_PREFIX)) {
      encoded = encoded.slice(TRANSFER_PREFIX.length).trim();
    }

    const binary = atob(encoded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const jsonStr = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(jsonStr) as Partial<Exam>;

    if (!parsed.id || !Array.isArray(parsed.questions) || parsed.questions.length === 0) {
      return null;
    }

    return {
      id: parsed.id,
      ownerId: 'professor',
      title: parsed.title || 'Avaliação Importada',
      subject: parsed.subject || 'Geral',
      studentClass: parsed.studentClass || 'Turma',
      totalScore: Number(parsed.totalScore) || 10,
      questions: parsed.questions,
      updatedAtMs: Date.now(),
    };
  } catch {
    return null;
  }
}
