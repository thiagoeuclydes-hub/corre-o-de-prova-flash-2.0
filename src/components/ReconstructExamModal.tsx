import { useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertCircle,
  CheckCircle2,
  ImagePlus,
  Loader2,
  QrCode,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  generateExamCode,
  LIMITS,
  OPTIONS,
  type Exam,
  type ExamQuestion,
  type OptionLetter,
  type QuestionType,
} from '../types';

interface ReconstructExamModalProps {
  isOpen: boolean;
  existingExamIds: Set<string>;
  getAuthToken: () => Promise<string | null>;
  onRequireAuth: () => void;
  onSessionExpired: () => void;
  onRestoreExam: (exam: Exam) => Promise<void> | void;
  onNotify: (msg: string, type: 'success' | 'error' | 'info' | 'warning') => void;
  onClose: () => void;
}

interface UploadedRecoveryImage {
  id: string;
  fileName: string;
  dataUrl: string;
  qrCode: string | null;
}

interface DraftQuestion {
  num: number;
  type: QuestionType;
  answer: OptionLetter | '';
  expectedAnswer: string;
}

interface DraftExam {
  id: string;
  title: string;
  subject: string;
  studentClass: string;
  totalScore: number;
  questions: DraftQuestion[];
  summaryNote: string;
  detectedQrFromImage: boolean;
}

function extractExamCodeFromQr(rawText: string): string | null {
  const clean = rawText.trim().toUpperCase();
  if (clean.startsWith('FLASH:')) {
    return clean.replace('FLASH:', '').trim().replace(/[^A-Z0-9-]/g, '');
  }
  const prvMatch = clean.match(/PRV-[A-Z0-9]{3,12}/);
  if (prvMatch) {
    return prvMatch[0];
  }
  if (/^[A-Z0-9-]{4,32}$/.test(clean)) {
    return clean;
  }
  return null;
}

async function prepareRecoveryImage(file: File): Promise<UploadedRecoveryImage> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Não foi possível ler a imagem.'));
    };
    reader.onerror = () => reject(new Error('Erro ao abrir o arquivo selecionado.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Imagem inválida ou corrompida.'));
    image.src = rawDataUrl;
  });

  const canvas = document.createElement('canvas');
  const MAX_DIM = 1400;
  const scale = Math.min(1, MAX_DIM / Math.max(img.width, img.height));
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Falha ao processar a imagem no navegador.');
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  let qrCode: string | null = null;
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
      inversionAttempts: 'attemptBoth',
    });
    if (decoded?.data) {
      qrCode = extractExamCodeFromQr(decoded.data);
    }
  } catch {
    qrCode = null;
  }

  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  return {
    id: crypto.randomUUID(),
    fileName: file.name || 'imagem.jpg',
    dataUrl,
    qrCode,
  };
}

export function ReconstructExamModal({
  isOpen,
  existingExamIds,
  getAuthToken,
  onRequireAuth,
  onSessionExpired,
  onRestoreExam,
  onNotify,
  onClose,
}: ReconstructExamModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [images, setImages] = useState<UploadedRecoveryImage[]>([]);
  const [manualCodeHint, setManualCodeHint] = useState('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftExam | null>(null);
  const [qCountInput, setQCountInput] = useState('10');

  if (!isOpen) return null;

  const detectedQr = images.find((img) => Boolean(img.qrCode))?.qrCode || null;

  const resetAll = () => {
    setImages([]);
    setManualCodeHint('');
    setErrorMsg(null);
    setDraft(null);
    setIsAnalyzing(false);
    setIsRestoring(false);
  };

  const handleClose = () => {
    if (isAnalyzing || isRestoring) return;
    resetAll();
    onClose();
  };

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setErrorMsg(null);
    const remainingSlots = 3 - images.length;
    if (remainingSlots <= 0) {
      onNotify('Você já enviou o limite de 3 imagens.', 'warning');
      return;
    }

    const picked = Array.from(fileList)
      .filter((f) => f.type.startsWith('image/'))
      .slice(0, remainingSlots);

    if (picked.length === 0) {
      setErrorMsg('Selecione apenas arquivos de imagem (PNG, JPG ou print da tela).');
      return;
    }

    try {
      const prepared = await Promise.all(picked.map((f) => prepareRecoveryImage(f)));
      setImages((prev) => [...prev, ...prepared].slice(0, 3));
      const foundQr = prepared.find((p) => p.qrCode)?.qrCode;
      if (foundQr) {
        onNotify(`QR Code lido na imagem: ${foundQr}`, 'success');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Não foi possível carregar a imagem.');
    }
  };

  const handleAnalyzeImages = async () => {
    if (images.length === 0) {
      setErrorMsg('Envie pelo menos 1 imagem da folha de respostas, QR Code ou gabarito.');
      return;
    }

    const token = await getAuthToken();
    if (!token) {
      onRequireAuth();
      return;
    }

    setIsAnalyzing(true);
    setErrorMsg(null);

    try {
      const qrHint =
        detectedQr ||
        (manualCodeHint.trim() ? manualCodeHint.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') : null);

      const response = await fetch('/api/reconstruct-exam', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          images: images.map((img) => ({
            imageBase64: img.dataUrl.split(',')[1] || '',
            mimeType: 'image/jpeg',
          })),
          detectedQrCode: qrHint,
        }),
      });

      const payload = (await response.json()) as {
        examCode?: string;
        title?: string;
        subject?: string;
        studentClass?: string;
        totalScore?: number;
        detectedAnswerKey?: boolean;
        summaryNote?: string;
        questions?: Array<{
          num?: number;
          type?: string;
          answer?: string;
          expectedAnswer?: string;
        }>;
        error?: string;
      };

      if (response.status === 401) {
        onSessionExpired();
        throw new Error(payload.error || 'Sessão expirada. Entre novamente.');
      }

      if (!response.ok) {
        throw new Error(payload.error || 'Falha ao ler a imagem da prova.');
      }

      const cleanCodeFromAi = (payload.examCode || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9-]/g, '');
      const finalCode =
        detectedQr ||
        (/^[A-Z0-9-]{3,32}$/.test(cleanCodeFromAi) ? cleanCodeFromAi : '') ||
        (qrHint && /^[A-Z0-9-]{3,32}$/.test(qrHint) ? qrHint : '') ||
        generateExamCode();

      const rawQs = Array.isArray(payload.questions) ? payload.questions.slice(0, LIMITS.QUESTIONS_MAX) : [];
      const parsedQuestions: DraftQuestion[] =
        rawQs.length > 0
          ? rawQs.map((q, idx) => {
              const letter = (q.answer || '').trim().toUpperCase();
              const validOpt = (OPTIONS as readonly string[]).includes(letter)
                ? (letter as OptionLetter)
                : '';
              return {
                num: idx + 1,
                type: q.type === 'open' ? 'open' : 'objective',
                answer: validOpt,
                expectedAnswer: (q.expectedAnswer || '')
                  .trim()
                  .toUpperCase()
                  .slice(0, LIMITS.OPEN_ANSWER_MAX),
              };
            })
          : Array.from({ length: 10 }, (_, idx) => ({
              num: idx + 1,
              type: 'objective' as QuestionType,
              answer: '' as OptionLetter | '',
              expectedAnswer: '',
            }));

      setQCountInput(String(parsedQuestions.length));
      setDraft({
        id: finalCode,
        title: (payload.title || 'Prova Recuperada').trim().slice(0, LIMITS.TITLE_MAX),
        subject: (payload.subject || 'Geral').trim().slice(0, LIMITS.SUBJECT_MAX),
        studentClass: (payload.studentClass || 'Turma A').trim().slice(0, LIMITS.CLASS_MAX),
        totalScore: Math.min(
          LIMITS.TOTAL_SCORE_MAX,
          Math.max(LIMITS.TOTAL_SCORE_MIN, Number(payload.totalScore) || 10)
        ),
        questions: parsedQuestions,
        summaryNote:
          payload.summaryNote ||
          'Confira os dados e o gabarito abaixo antes de restaurar a prova.',
        detectedQrFromImage: Boolean(detectedQr || /^[A-Z0-9-]{3,32}$/.test(cleanCodeFromAi)),
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Não foi possível analisar as imagens enviadas.'
      );
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleApplyDraftQCount = () => {
    if (!draft) return;
    let count = parseInt(qCountInput, 10);
    if (isNaN(count) || count < 1) count = 1;
    if (count > LIMITS.QUESTIONS_MAX) count = LIMITS.QUESTIONS_MAX;
    setQCountInput(String(count));

    const nextQuestions =
      count > draft.questions.length
        ? [
            ...draft.questions,
            ...Array.from({ length: count - draft.questions.length }, (_, i) => ({
              num: draft.questions.length + i + 1,
              type: 'objective' as QuestionType,
              answer: '' as OptionLetter | '',
              expectedAnswer: '',
            })),
          ]
        : draft.questions.slice(0, count);

    setDraft({ ...draft, questions: nextQuestions });
  };

  const handleFillMissingWithA = () => {
    if (!draft) return;
    setDraft({
      ...draft,
      questions: draft.questions.map((q) =>
        q.type === 'objective' && !q.answer ? { ...q, answer: 'A' } : q
      ),
    });
  };

  const missingObjCount = draft
    ? draft.questions.filter((q) => q.type === 'objective' && !q.answer).length
    : 0;

  const cleanDraftCode = draft
    ? draft.id.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '')
    : '';
  const codeIsValid = /^[A-Z0-9-]{3,32}$/.test(cleanDraftCode);
  const codeAlreadyExists = Boolean(cleanDraftCode && existingExamIds.has(cleanDraftCode));

  const handleConfirmRestore = async () => {
    if (!draft || !codeIsValid || missingObjCount > 0) return;

    setIsRestoring(true);
    try {
      const normalizedQuestions: ExamQuestion[] = draft.questions.map((q, idx) => ({
        num: idx + 1,
        type: q.type,
        answer: q.type === 'objective' && q.answer ? q.answer : 'A',
        expectedAnswer: q.type === 'open' ? q.expectedAnswer.toUpperCase().slice(0, LIMITS.OPEN_ANSWER_MAX) : '',
      }));

      await onRestoreExam({
        id: cleanDraftCode,
        ownerId: 'professor',
        title: draft.title.trim() || 'Prova Recuperada',
        subject: draft.subject.trim() || 'Geral',
        studentClass: draft.studentClass.trim() || 'Turma A',
        totalScore: Math.min(
          LIMITS.TOTAL_SCORE_MAX,
          Math.max(LIMITS.TOTAL_SCORE_MIN, Number(draft.totalScore) || 10)
        ),
        questions: normalizedQuestions,
        updatedAtMs: Date.now(),
      });

      resetAll();
      onClose();
    } finally {
      setIsRestoring(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-xl max-w-2xl w-full max-h-[92vh] flex flex-col border border-slate-200 overflow-hidden shadow-xl">
        {/* Cabeçalho */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50/70 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <ImagePlus className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900 truncate">
                Recuperar Prova pela Foto / QR Code
              </h2>
              <p className="text-xs text-slate-500 truncate">
                Envie a imagem do cartão-resposta ou do gabarito para remontar a prova apagada
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Fechar"
            className="p-1.5 rounded-lg hover:bg-slate-200/70 text-slate-500 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Conteúdo */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {!draft ? (
            <>
              <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-3.5 text-xs text-indigo-950 leading-relaxed space-y-1">
                <p className="font-bold">Como funciona a recuperação:</p>
                <p>
                  1. Envie a foto ou print da <strong>folha com o QR Code</strong> (para recuperar o
                  código exato, título, disciplina e questões).
                </p>
                <p>
                  2. Se tiver o <strong>gabarito marcado ou anotado</strong> em outra foto, envie
                  junto (até 3 imagens). A IA lê as respostas automaticamente!
                </p>
              </div>

              {/* Área de upload */}
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void handleFilesSelected(e.dataTransfer.files);
                }}
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-slate-300 hover:border-indigo-400 bg-slate-50/70 hover:bg-indigo-50/30 rounded-xl p-6 text-center cursor-pointer transition-colors"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleFilesSelected(e.target.files);
                    e.target.value = '';
                  }}
                />
                <Upload className="w-8 h-8 text-indigo-600 mx-auto mb-2" />
                <p className="text-sm font-bold text-slate-900">
                  Toque para selecionar ou arraste as imagens aqui
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Foto do cartão impresso, print do PDF ou foto do gabarito (até 3 imagens)
                </p>
              </div>

              {/* Lista de imagens selecionadas */}
              {images.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700">
                      Imagens selecionadas ({images.length}/3)
                    </span>
                    {detectedQr && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-mono font-bold">
                        <QrCode className="w-3.5 h-3.5" />
                        QR lido: {detectedQr}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {images.map((img) => (
                      <div
                        key={img.id}
                        className="relative rounded-lg border border-slate-200 bg-white p-2 flex flex-col gap-1.5"
                      >
                        <img
                          src={img.dataUrl}
                          alt={img.fileName}
                          className="w-full h-32 object-contain bg-slate-100 rounded"
                        />
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[11px] text-slate-600 truncate">
                            {img.qrCode ? `QR: ${img.qrCode}` : img.fileName}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setImages((prev) => prev.filter((item) => item.id !== img.id))
                            }
                            aria-label="Remover imagem"
                            className="p-1 rounded hover:bg-rose-50 text-slate-400 hover:text-rose-600 transition-colors shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Código manual opcional caso o QR esteja cortado */}
              <div>
                <label
                  htmlFor="recovery-code-hint"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Código da prova (opcional — preenchemos sozinhos se estiver legível na imagem)
                </label>
                <input
                  id="recovery-code-hint"
                  type="text"
                  maxLength={32}
                  value={manualCodeHint}
                  onChange={(e) => setManualCodeHint(e.target.value.toUpperCase())}
                  placeholder="Ex: PRV-9K2M4"
                  className="w-full px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-mono uppercase focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>

              {errorMsg && (
                <div className="bg-rose-50 border border-rose-200 rounded-lg p-3 flex items-start gap-2 text-xs text-rose-800">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </>
          ) : (
            <>
              {/* Resumo do que foi lido */}
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 flex items-start gap-2.5 text-xs text-emerald-950">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold">Prova reconstruída com sucesso! Confira os dados:</p>
                  <p>{draft.summaryNote}</p>
                  {draft.detectedQrFromImage && (
                    <p className="text-emerald-800 font-semibold">
                      O código original ({cleanDraftCode}) foi mantido para que as folhas já
                      impressas voltem a funcionar na leitura.
                    </p>
                  )}
                </div>
              </div>

              {codeAlreadyExists && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-900">
                  Já existe uma prova com o código <strong>{cleanDraftCode}</strong> na sua lista.
                  Ao restaurar, ela será atualizada com os dados abaixo.
                </div>
              )}

              {/* Campos editáveis da prova */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Código da Prova (QR Code)
                  </label>
                  <input
                    type="text"
                    maxLength={32}
                    value={draft.id}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        id: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''),
                      })
                    }
                    className={`w-full px-3 py-2 rounded-lg border text-xs font-mono font-bold uppercase outline-none focus:ring-2 ${
                      codeIsValid
                        ? 'border-slate-300 focus:ring-indigo-500'
                        : 'border-rose-400 focus:ring-rose-500'
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nota Máxima
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min={LIMITS.TOTAL_SCORE_MIN}
                    max={LIMITS.TOTAL_SCORE_MAX}
                    value={draft.totalScore}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      setDraft({
                        ...draft,
                        totalScore: isNaN(val)
                          ? 10
                          : Math.min(LIMITS.TOTAL_SCORE_MAX, Math.max(1, val)),
                      });
                    }}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Título da Prova
                  </label>
                  <input
                    type="text"
                    maxLength={LIMITS.TITLE_MAX}
                    value={draft.title}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Disciplina
                  </label>
                  <input
                    type="text"
                    maxLength={LIMITS.SUBJECT_MAX}
                    value={draft.subject}
                    onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Turma</label>
                  <input
                    type="text"
                    maxLength={LIMITS.CLASS_MAX}
                    value={draft.studentClass}
                    onChange={(e) => setDraft({ ...draft, studentClass: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>
              </div>

              {/* Gabarito */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-4">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Gabarito ({draft.questions.length} questões)
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Confira ou complete as respostas corretas antes de salvar
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={LIMITS.QUESTIONS_MAX}
                      value={qCountInput}
                      onChange={(e) => setQCountInput(e.target.value)}
                      className="w-16 px-2 py-1.5 rounded-lg border border-slate-300 text-xs font-mono text-center"
                    />
                    <button
                      type="button"
                      onClick={handleApplyDraftQCount}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold"
                    >
                      Ajustar Qtd
                    </button>
                  </div>
                </div>

                {missingObjCount > 0 && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
                    <span>
                      Falta marcar a alternativa correta em{' '}
                      <strong>{missingObjCount} questão(ões)</strong> abaixo.
                    </span>
                    <button
                      type="button"
                      onClick={handleFillMissingWithA}
                      className="px-2.5 py-1 rounded-md bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 text-[11px] font-semibold"
                    >
                      Preencher faltantes com A
                    </button>
                  </div>
                )}

                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl px-3 max-h-72 overflow-y-auto">
                  {draft.questions.map((q, idx) => {
                    const isOpenQ = q.type === 'open';
                    const needsChoice = !isOpenQ && !q.answer;
                    return (
                      <div key={q.num} className="py-2.5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-7 h-7 rounded-md text-xs font-mono font-bold flex items-center justify-center ${
                                needsChoice
                                  ? 'bg-amber-500 text-slate-950'
                                  : 'bg-slate-900 text-white'
                              }`}
                            >
                              {String(q.num).padStart(2, '0')}
                            </span>
                            <div className="inline-flex rounded-md bg-slate-100 p-0.5 border border-slate-200">
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    questions: draft.questions.map((item, i) =>
                                      i === idx ? { ...item, type: 'objective' } : item
                                    ),
                                  })
                                }
                                className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                                  !isOpenQ ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                                }`}
                              >
                                Objetiva
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    questions: draft.questions.map((item, i) =>
                                      i === idx ? { ...item, type: 'open' } : item
                                    ),
                                  })
                                }
                                className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                                  isOpenQ ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600'
                                }`}
                              >
                                Aberta
                              </button>
                            </div>
                          </div>

                          {!isOpenQ ? (
                            <div className="flex items-center gap-1">
                              {OPTIONS.map((opt) => (
                                <button
                                  key={opt}
                                  type="button"
                                  onClick={() =>
                                    setDraft({
                                      ...draft,
                                      questions: draft.questions.map((item, i) =>
                                        i === idx ? { ...item, answer: opt } : item
                                      ),
                                    })
                                  }
                                  className={`w-8 h-8 rounded-md text-xs font-bold border transition-colors ${
                                    q.answer === opt
                                      ? 'bg-emerald-600 border-emerald-600 text-white'
                                      : 'bg-white border-slate-300 text-slate-700 hover:border-indigo-400'
                                  }`}
                                >
                                  {opt}
                                </button>
                              ))}
                            </div>
                          ) : (
                            <input
                              type="text"
                              maxLength={LIMITS.OPEN_ANSWER_MAX}
                              value={q.expectedAnswer}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  questions: draft.questions.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          expectedAnswer: e.target.value
                                            .toUpperCase()
                                            .slice(0, LIMITS.OPEN_ANSWER_MAX),
                                        }
                                      : item
                                  ),
                                })
                              }
                              placeholder="Resposta esperada (opcional)"
                              className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-md border border-slate-300 text-xs font-mono uppercase focus:ring-2 focus:ring-indigo-500 outline-none"
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Rodapé com ações */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 shrink-0">
          {!draft ? (
            <>
              <button
                type="button"
                onClick={handleClose}
                disabled={isAnalyzing}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={images.length === 0 || isAnalyzing}
                onClick={handleAnalyzeImages}
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 transition-colors"
              >
                {isAnalyzing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Lendo imagem com IA...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Ler Imagem e Montar Prova</span>
                  </>
                )}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={isRestoring}
                onClick={() => {
                  setDraft(null);
                  setErrorMsg(null);
                }}
                className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Enviar outra foto</span>
              </button>
              <button
                type="button"
                disabled={isRestoring || !codeIsValid || missingObjCount > 0}
                onClick={handleConfirmRestore}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 transition-colors"
              >
                {isRestoring ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Restaurando...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Restaurar e Abrir Prova</span>
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
