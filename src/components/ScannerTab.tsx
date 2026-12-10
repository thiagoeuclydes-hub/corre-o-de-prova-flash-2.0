import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Aperture,
  CheckCircle2,
  Flashlight,
  QrCode,
  RefreshCw,
  Save,
  Upload,
  Video,
  XCircle,
  AlertCircle,
} from 'lucide-react';
import {
  LIMITS,
  OPTIONS,
  type Exam,
  type ExamResult,
  type ScannedAnswer,
} from '../types';

interface ScannerTabProps {
  exam: Exam;
  allExams: Exam[];
  getAuthToken: () => Promise<string | null>;
  onRequireAuth: () => void;
  onSessionExpired: () => void;
  onSelectExamByCode: (code: string) => Promise<Exam | null>;
  onSaveResult: (
    result: Omit<ExamResult, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
  ) => Promise<boolean>;
  onNotify: (msg: string, type: 'success' | 'error' | 'info' | 'warning') => void;
}

interface ApiGradeAnswer {
  n: number;
  opt?: string;
  txt?: string;
  sc?: number;
  note?: string;
}

interface ApiGradeResponse {
  studentName?: string;
  studentCode?: string;
  answers?: ApiGradeAnswer[];
  error?: string;
}

function extractExamCodeFromQr(rawText: string): string | null {
  const clean = rawText.trim().toUpperCase();
  if (clean.startsWith('FLASH:')) {
    return clean.replace('FLASH:', '').trim();
  }
  if (clean.startsWith('PRV-')) {
    return clean;
  }
  return null;
}

export function ScannerTab({
  exam,
  allExams,
  getAuthToken,
  onRequireAuth,
  onSessionExpired,
  onSelectExamByCode,
  onSaveResult,
  onNotify,
}: ScannerTabProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const detectCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const qrTimerRef = useRef<number | null>(null);
  const stableFramesRef = useRef<number>(0);
  const lastQrRef = useRef<string | null>(null);
  const isProcessingRef = useRef<boolean>(false);

  const [cameraActive, setCameraActive] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [autoCapture, setAutoCapture] = useState(true);
  const [detectedQr, setDetectedQr] = useState<string | null>(null);
  const [qrConfirmed, setQrConfirmed] = useState(false);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [scanStatusLabel, setScanStatusLabel] = useState('Aguardando leitura');

  const [studentName, setStudentName] = useState('');
  const [studentCode, setStudentCode] = useState('');
  const [scannedAnswers, setScannedAnswers] = useState<ScannedAnswer[]>([]);

  const stopCamera = useCallback(() => {
    if (qrTimerRef.current !== null) {
      window.clearInterval(qrTimerRef.current);
      qrTimerRef.current = null;
    }
    stableFramesRef.current = 0;
    lastQrRef.current = null;

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const totals = useMemo(() => {
    if (scannedAnswers.length === 0) {
      return { score: 0, correctCount: 0, wrongCount: 0 };
    }
    const qCount = exam.questions.length;
    const pointsPerQ = exam.totalScore / qCount;
    let earned = 0;
    let correct = 0;
    let wrong = 0;

    scannedAnswers.forEach((ans, idx) => {
      const q = exam.questions[idx];
      if (!q) return;
      if (q.type === 'open') {
        const ratio = ans.openScore || 0;
        earned += pointsPerQ * ratio;
        if (ratio >= 0.7) correct++;
        else wrong++;
      } else {
        if (ans.selected !== '' && ans.selected === q.answer) {
          earned += pointsPerQ;
          correct++;
        } else {
          wrong++;
        }
      }
    });

    return {
      score: Number(earned.toFixed(2)),
      correctCount: correct,
      wrongCount: wrong,
    };
  }, [scannedAnswers, exam]);

  const analyzeImageWithServer = useCallback(
    async (base64Image: string, mimeType: string, targetExam: Exam) => {
      setIsAnalyzing(true);
      setSavedSuccess(false);
      setScanStatusLabel('Lendo cartão com IA...');

      try {
        const token = await getAuthToken();
        if (!token) {
          setIsAnalyzing(false);
          isProcessingRef.current = false;
          setScanStatusLabel('Conecte sua conta Google para corrigir');
          onRequireAuth();
          return;
        }

        const response = await fetch('/api/grade', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            imageBase64: base64Image,
            mimeType,
            questions: targetExam.questions.map((q) => ({
              num: q.num,
              type: q.type,
              expectedAnswer: q.expectedAnswer,
            })),
          }),
        });

        if (response.status === 401) {
          onSessionExpired();
          return;
        }

        const data = (await response.json()) as ApiGradeResponse;
        if (!response.ok) {
          throw new Error(data.error || `Erro no servidor (${response.status})`);
        }

        const rawAnswers = Array.isArray(data.answers) ? data.answers : [];
        const cleanName = (data.studentName || '').trim().toUpperCase().slice(0, LIMITS.STUDENT_NAME_MAX);
        const cleanCode = (data.studentCode || '').replace(/\D/g, '').slice(0, 4);

        const mapped: ScannedAnswer[] = targetExam.questions.map((q, idx) => {
          const found = rawAnswers.find((a) => Number(a.n) === Number(q.num)) || rawAnswers[idx];
          if (q.type === 'open') {
            const rawScore = Number(found?.sc);
            const scoreRatio = !isNaN(rawScore) ? Math.min(1, Math.max(0, rawScore)) : 0;
            return {
              num: q.num,
              type: 'open',
              selected: '',
              writtenText: (found?.txt || '').trim().toUpperCase().slice(0, LIMITS.OPEN_ANSWER_MAX),
              openScore: scoreRatio,
              feedback: (found?.note || '').trim(),
              expectedAnswer: q.expectedAnswer || '',
            };
          }
          const opt = (found?.opt || '').trim().toUpperCase();
          return {
            num: q.num,
            type: 'objective',
            selected: (OPTIONS as readonly string[]).includes(opt) ? opt : '',
            writtenText: '',
            openScore: 0,
            feedback: (found?.note || '').trim(),
            expectedAnswer: '',
          };
        });

        setStudentName(cleanName);
        setStudentCode(cleanCode);
        setScannedAnswers(mapped);
        setScanStatusLabel(`Corrigido · ${targetExam.id}`);
        onNotify('Cartão lido com sucesso! Confira e salve a nota.', 'success');
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Erro ao corrigir imagem.';
        setScanStatusLabel('Falha na leitura');
        onNotify(message, 'error');
      } finally {
        setIsAnalyzing(false);
        isProcessingRef.current = false;
      }
    },
    [getAuthToken, onNotify, onRequireAuth, onSessionExpired]
  );

  const captureAndAnalyze = useCallback(
    async (preDetectedQrCode: string | null) => {
      const video = videoRef.current;
      const canvas = captureCanvasRef.current;
      if (!video || !canvas || !video.videoWidth || !video.videoHeight || isProcessingRef.current) {
        return;
      }

      isProcessingRef.current = true;
      const MAX_DIM = 1024;
      const scale = Math.min(1, MAX_DIM / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);

      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        isProcessingRef.current = false;
        return;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      let activeExam = exam;
      let qrCode = preDetectedQrCode;

      if (!qrCode) {
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
          inversionAttempts: 'dontInvert',
        });
        if (decoded?.data) {
          qrCode = extractExamCodeFromQr(decoded.data);
        }
      }

      if (qrCode) {
        setDetectedQr(qrCode);
        setQrConfirmed(true);
        if (exam.id !== qrCode) {
          const matched = await onSelectExamByCode(qrCode);
          if (matched) activeExam = matched;
        }
      }

      const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
      stopCamera();
      setPreviewDataUrl(dataUrl);
      await analyzeImageWithServer(dataUrl.split(',')[1], 'image/jpeg', activeExam);
    },
    [analyzeImageWithServer, exam, onSelectExamByCode, stopCamera]
  );

  const startCamera = useCallback(async () => {
    try {
      stopCamera();
      isProcessingRef.current = false;
      setPreviewDataUrl(null);
      setDetectedQr(null);
      setQrConfirmed(false);

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }

      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) return;

      video.srcObject = stream;
      video.muted = true;
      await video.play();
      setCameraActive(true);

      const videoTrack = stream.getVideoTracks()[0];
      const caps =
        videoTrack && typeof videoTrack.getCapabilities === 'function'
          ? (videoTrack.getCapabilities() as MediaTrackCapabilities & { torch?: boolean })
          : {};
      setTorchSupported(Boolean(caps.torch) || /Android|iPhone|iPad/i.test(navigator.userAgent));

      qrTimerRef.current = window.setInterval(async () => {
        const vid = videoRef.current;
        const dCanvas = detectCanvasRef.current;
        if (!vid || !dCanvas || isProcessingRef.current || vid.readyState < 2 || !vid.videoWidth) {
          return;
        }

        const scale = Math.min(1, 720 / vid.videoWidth);
        dCanvas.width = Math.floor(vid.videoWidth * scale);
        dCanvas.height = Math.floor(vid.videoHeight * scale);
        const dCtx = dCanvas.getContext('2d', { willReadFrequently: true });
        if (!dCtx) return;

        dCtx.drawImage(vid, 0, 0, dCanvas.width, dCanvas.height);
        const imgData = dCtx.getImageData(0, 0, dCanvas.width, dCanvas.height);
        const code = jsQR(imgData.data, imgData.width, imgData.height, {
          inversionAttempts: 'dontInvert',
        });

        const parsedCode = code?.data ? extractExamCodeFromQr(code.data) : null;

        if (parsedCode) {
          if (parsedCode === lastQrRef.current) {
            stableFramesRef.current += 1;
          } else {
            lastQrRef.current = parsedCode;
            stableFramesRef.current = 1;
          }

          setDetectedQr(parsedCode);
          const foundLocally = allExams.find((e) => e.id === parsedCode);
          if (foundLocally && exam.id !== parsedCode) {
            await onSelectExamByCode(parsedCode);
          }

          const ready = autoCapture && stableFramesRef.current >= 2;
          setQrConfirmed(ready);

          if (ready && !isProcessingRef.current) {
            if (qrTimerRef.current !== null) {
              window.clearInterval(qrTimerRef.current);
              qrTimerRef.current = null;
            }
            captureAndAnalyze(parsedCode);
          }
        } else {
          stableFramesRef.current = 0;
          lastQrRef.current = null;
          setDetectedQr(null);
          setQrConfirmed(false);
        }
      }, 350);
    } catch {
      onNotify(
        'Não foi possível acessar a câmera. Verifique as permissões ou use "Enviar Foto".',
        'error'
      );
    }
  }, [allExams, autoCapture, captureAndAnalyze, exam.id, onNotify, onSelectExamByCode, stopCamera]);

  const handleToggleTorch = async () => {
    const stream = streamRef.current;
    if (!stream) return;
    const track = stream.getVideoTracks()[0];
    if (!track) return;

    try {
      const next = !torchOn;
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      onNotify('Lanterna não suportada neste navegador ou câmera.', 'warning');
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    stopCamera();

    const reader = new FileReader();
    reader.onload = (ev) => {
      const rawDataUrl = ev.target?.result;
      if (typeof rawDataUrl !== 'string') return;
      const img = new Image();
      img.onload = async () => {
        const canvas = captureCanvasRef.current;
        if (!canvas) return;
        const MAX_DIM = 1024;
        const scale = Math.min(1, MAX_DIM / Math.max(img.width, img.height));
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;

        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const optimizedUrl = canvas.toDataURL('image/jpeg', 0.82);
        setPreviewDataUrl(optimizedUrl);

        let activeExam = exam;
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
          inversionAttempts: 'dontInvert',
        });
        if (decoded?.data) {
          const qrCode = extractExamCodeFromQr(decoded.data);
          if (qrCode) {
            setDetectedQr(qrCode);
            setQrConfirmed(true);
            if (exam.id !== qrCode) {
              const matched = await onSelectExamByCode(qrCode);
              if (matched) activeExam = matched;
            }
          }
        }

        await analyzeImageWithServer(optimizedUrl.split(',')[1], 'image/jpeg', activeExam);
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleOverrideObjective = (idx: number, opt: string) => {
    setScannedAnswers((prev) =>
      prev.map((item, i) =>
        i === idx
          ? {
              ...item,
              selected: item.selected === opt ? '' : opt,
              feedback: '',
            }
          : item
      )
    );
    setSavedSuccess(false);
  };

  const handleOverrideOpenScore = (idx: number, ratio: number) => {
    setScannedAnswers((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, openScore: ratio } : item))
    );
    setSavedSuccess(false);
  };

  const handleOverrideOpenText = (idx: number, text: string) => {
    setScannedAnswers((prev) =>
      prev.map((item, i) =>
        i === idx
          ? { ...item, writtenText: text.toUpperCase().slice(0, LIMITS.OPEN_ANSWER_MAX) }
          : item
      )
    );
    setSavedSuccess(false);
  };

  const handleSave = async () => {
    if (scannedAnswers.length === 0) return;
    setIsSaving(true);
    const cleanName = studentName.trim().toUpperCase() || 'ALUNO SEM NOME';
    const ok = await onSaveResult({
      examId: exam.id,
      studentName: cleanName.slice(0, LIMITS.STUDENT_NAME_MAX),
      studentCode: studentCode.slice(0, LIMITS.STUDENT_CODE_MAX),
      score: totals.score,
      totalScore: exam.totalScore,
      correctCount: totals.correctCount,
      wrongCount: totals.wrongCount,
      totalQuestions: exam.questions.length,
      answers: scannedAnswers,
    });
    setIsSaving(false);
    if (ok) {
      setSavedSuccess(true);
      setScanStatusLabel('Nota salva');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Coluna Esquerda: Câmera / Upload */}
      <div className="lg:col-span-6 bg-white rounded-xl p-5 border border-slate-200 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h1 className="text-base font-bold text-slate-900">Leitura Óptica por Câmera</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Prova ativa: <span className="font-semibold text-slate-800">{exam.title}</span>{' '}
              <span aria-hidden="true">·</span>{' '}
              <span className="font-mono font-semibold text-indigo-700">{exam.id}</span>
            </p>
          </div>
        </div>

        {/* Status do QR Code */}
        <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
            <QrCode
              className={`w-4 h-4 shrink-0 ${
                detectedQr ? 'text-emerald-600' : 'text-slate-400'
              }`}
            />
            <span>
              {detectedQr
                ? qrConfirmed
                  ? `QR Code confirmado (${detectedQr}) — iniciando leitura...`
                  : `QR Code detectado (${detectedQr}) — mantenha firme`
                : cameraActive
                ? 'Procurando QR Code central do cartão...'
                : 'Abra a câmera ou envie uma foto do cartão-resposta'}
            </span>
          </div>
          {detectedQr && (
            <span className="text-xs font-mono font-bold text-indigo-700">{detectedQr}</span>
          )}
        </div>

        {/* Toggle Captura Automática */}
        <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
          <label
            htmlFor="toggle-auto-capture"
            className="text-xs font-semibold text-slate-700 flex items-center gap-2 cursor-pointer"
          >
            <input
              id="toggle-auto-capture"
              type="checkbox"
              checked={autoCapture}
              onChange={(e) => setAutoCapture(e.target.checked)}
              className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500"
            />
            <span>Capturar automaticamente ao reconhecer o QR Code</span>
          </label>
        </div>

        {/* Área da Câmera / Prévia */}
        <div className="relative w-full aspect-[3/4] max-h-[460px] bg-slate-900 rounded-xl overflow-hidden flex items-center justify-center border border-slate-800">
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            className={`w-full h-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
          />

          <canvas ref={captureCanvasRef} className="hidden" />
          <canvas ref={detectCanvasRef} className="hidden" />

          {previewDataUrl && !cameraActive && (
            <img
              src={previewDataUrl}
              alt="Prévia do cartão-resposta capturado"
              className="w-full h-full object-contain bg-slate-950"
            />
          )}

          {!cameraActive && !previewDataUrl && (
            <div className="text-center p-6 space-y-3 max-w-xs">
              <div className="w-14 h-14 rounded-xl bg-slate-800 text-indigo-400 flex items-center justify-center mx-auto">
                <QrCode className="w-7 h-7" />
              </div>
              <p className="text-sm font-semibold text-slate-200">
                Aponte a câmera para o cartão-resposta
              </p>
              <p className="text-xs text-slate-400 leading-relaxed">
                O sistema identifica a prova pelo QR Code central, lê o nome, as bolinhas e as
                questões abertas automaticamente.
              </p>
            </div>
          )}

          {cameraActive && (
            <div className="absolute inset-0 pointer-events-none p-4 flex flex-col justify-between">
              <div className="flex justify-between items-start">
                <div className="w-7 h-7 border-t-3 border-l-3 border-emerald-400 rounded-tl-md" />
                <div
                  className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold flex items-center gap-1.5 ${
                    detectedQr
                      ? 'border-emerald-400 bg-emerald-950/85 text-emerald-200'
                      : 'border-amber-300/80 bg-black/65 text-amber-200'
                  }`}
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>{detectedQr ? detectedQr : 'Enquadre o QR Code'}</span>
                </div>
                <div className="w-7 h-7 border-t-3 border-r-3 border-emerald-400 rounded-tr-md" />
              </div>

              <div className="scanner-laser absolute left-5 right-5 top-12 h-0.5 bg-emerald-400/90" />

              <div className="flex justify-between items-end">
                <div className="w-7 h-7 border-b-3 border-l-3 border-emerald-400 rounded-bl-md" />
                <span className="bg-black/75 text-white text-[11px] font-medium px-3 py-1 rounded-md">
                  Mantenha toda a folha A5 visível e sem sombras
                </span>
                <div className="w-7 h-7 border-b-3 border-r-3 border-emerald-400 rounded-br-md" />
              </div>
            </div>
          )}

          {isAnalyzing && (
            <div className="absolute inset-0 bg-slate-950/85 backdrop-blur-xs flex flex-col items-center justify-center text-white p-6 text-center z-20">
              <div className="w-12 h-12 border-4 border-indigo-400 border-t-transparent rounded-full animate-spin mb-4" />
              <p className="text-base font-bold">Analisando cartão-resposta...</p>
              <p className="text-xs text-slate-300 mt-1 max-w-xs">
                Conferindo marcações objetivas, nome do aluno e respostas nas caixas
              </p>
            </div>
          )}
        </div>

        {/* Botões de Controle */}
        <div className="flex flex-wrap gap-2.5">
          {!cameraActive && (
            <button
              type="button"
              onClick={startCamera}
              className="flex-1 py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
            >
              {previewDataUrl ? <RefreshCw className="w-4 h-4" /> : <Video className="w-4 h-4" />}
              <span>{previewDataUrl ? 'Ler Próximo Cartão' : 'Abrir Câmera'}</span>
            </button>
          )}

          {cameraActive && (
            <>
              <button
                type="button"
                onClick={() => captureAndAnalyze(detectedQr)}
                className="flex-1 py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
              >
                <Aperture className="w-4 h-4" />
                <span>Capturar Agora</span>
              </button>

              {torchSupported && (
                <button
                  type="button"
                  onClick={handleToggleTorch}
                  className={`py-2.5 px-4 rounded-lg text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap border transition-colors ${
                    torchOn
                      ? 'bg-amber-400 border-amber-500 text-slate-950'
                      : 'bg-slate-100 border-slate-300 text-slate-800 hover:bg-slate-200'
                  }`}
                >
                  <Flashlight className="w-4 h-4" />
                  <span>{torchOn ? 'Lanterna Ligada' : 'Lanterna'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={stopCamera}
                className="py-2.5 px-4 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs sm:text-sm font-semibold whitespace-nowrap transition-colors"
              >
                Fechar
              </button>
            </>
          )}

          <label className="flex-1 py-2.5 px-4 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer border border-slate-300 whitespace-nowrap transition-colors">
            <Upload className="w-4 h-4" />
            <span>Enviar Foto</span>
            <input type="file" accept="image/*" onChange={handleFileUpload} className="hidden" />
          </label>
        </div>
      </div>

      {/* Coluna Direita: Conferência e Ajuste Manual */}
      <div className="lg:col-span-6 bg-white rounded-xl p-5 border border-slate-200 space-y-5">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">Conferência e Nota</h2>
            <p className="text-xs text-slate-500 mt-0.5">{scanStatusLabel}</p>
          </div>
          {savedSuccess && (
            <span className="text-xs font-semibold text-emerald-700 flex items-center gap-1">
              <CheckCircle2 className="w-4 h-4" />
              Nota registrada
            </span>
          )}
        </div>

        {/* Dados do Aluno */}
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div className="sm:col-span-8">
            <label
              htmlFor="scanned-student-name"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Nome do Aluno
            </label>
            <input
              id="scanned-student-name"
              type="text"
              maxLength={LIMITS.STUDENT_NAME_MAX}
              value={studentName}
              onChange={(e) => {
                setStudentName(e.target.value.toUpperCase());
                setSavedSuccess(false);
              }}
              placeholder="EX: MARIA CLARA SILVA"
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-semibold uppercase focus:ring-2 focus:ring-indigo-500 outline-none"
            />
          </div>
          <div className="sm:col-span-4">
            <label
              htmlFor="scanned-student-code"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Nº / Matrícula
            </label>
            <input
              id="scanned-student-code"
              type="text"
              maxLength={LIMITS.STUDENT_CODE_MAX}
              value={studentCode}
              onChange={(e) => {
                setStudentCode(e.target.value.slice(0, LIMITS.STUDENT_CODE_MAX));
                setSavedSuccess(false);
              }}
              placeholder="0000"
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 outline-none"
            />
          </div>
        </div>

        {/* Resumo Numérico */}
        <div className="grid grid-cols-3 gap-3 border-y border-slate-100 py-4">
          <div>
            <p className="text-xs font-medium text-slate-500">Nota Final</p>
            <p className="text-2xl font-extrabold text-indigo-700 font-mono tabular-nums mt-0.5">
              {scannedAnswers.length > 0 ? totals.score.toFixed(1) : '--'}
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">Acertos</p>
            <p className="text-2xl font-extrabold text-emerald-700 font-mono tabular-nums mt-0.5">
              {scannedAnswers.length > 0
                ? `${totals.correctCount}/${exam.questions.length}`
                : '--'}
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">Erros</p>
            <p className="text-2xl font-extrabold text-rose-700 font-mono tabular-nums mt-0.5">
              {scannedAnswers.length > 0 ? totals.wrongCount : '--'}
            </p>
          </div>
        </div>

        {/* Lista de Questões Lidas */}
        <div>
          <p className="text-xs font-semibold text-slate-700 mb-2">
            Conferência por Questão (clique para ajustar manualmente se necessário):
          </p>

          {scannedAnswers.length === 0 ? (
            <div className="text-center py-10 px-4 text-xs text-slate-500 bg-slate-50 rounded-lg border border-dashed border-slate-300">
              Capture ou envie a foto de um cartão-resposta para conferir cada questão.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-[340px] overflow-y-auto pr-1">
              {scannedAnswers.map((ans, idx) => {
                const q = exam.questions[idx];
                if (!q) return null;

                if (q.type === 'open') {
                  const ratio = ans.openScore || 0;
                  return (
                    <div key={ans.num} className="py-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="w-7 h-7 rounded-md bg-indigo-600 text-white text-xs font-mono font-bold flex items-center justify-center tabular-nums">
                            {String(ans.num).padStart(2, '0')}
                          </span>
                          <span className="text-xs font-bold text-slate-800">
                            Aberta · Gab: {q.expectedAnswer || 'Livre'}
                          </span>
                        </div>

                        <div className="flex items-center gap-1">
                          {[0, 0.5, 1].map((val) => (
                            <button
                              key={val}
                              type="button"
                              onClick={() => handleOverrideOpenScore(idx, val)}
                              className={`px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors ${
                                ratio === val
                                  ? val === 1
                                    ? 'bg-emerald-600 border-emerald-600 text-white'
                                    : val === 0.5
                                    ? 'bg-amber-500 border-amber-500 text-white'
                                    : 'bg-rose-600 border-rose-600 text-white'
                                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              {val * 100}%
                            </button>
                          ))}
                        </div>
                      </div>

                      <input
                        type="text"
                        maxLength={LIMITS.OPEN_ANSWER_MAX}
                        value={ans.writtenText}
                        onChange={(e) => handleOverrideOpenText(idx, e.target.value)}
                        placeholder="(Em branco)"
                        className="w-full px-3 py-1.5 rounded-md border border-slate-200 bg-slate-50 text-xs font-mono uppercase text-slate-900 focus:bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
                      />

                      {ans.feedback && (
                        <p className="text-xs text-slate-600">
                          <span className="font-semibold">Avaliação:</span> {ans.feedback}
                        </p>
                      )}
                    </div>
                  );
                }

                const official = q.answer;
                const isCorrect = ans.selected !== '' && ans.selected === official;
                const isBlank = ans.selected === '';

                return (
                  <div
                    key={ans.num}
                    className="py-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className={`w-7 h-7 rounded-md text-xs font-mono font-bold flex items-center justify-center tabular-nums ${
                          isCorrect
                            ? 'bg-emerald-600 text-white'
                            : isBlank
                            ? 'bg-amber-500 text-white'
                            : 'bg-rose-600 text-white'
                        }`}
                      >
                        {String(ans.num).padStart(2, '0')}
                      </span>

                      <div className="text-xs">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                          {isCorrect ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          ) : isBlank ? (
                            <AlertCircle className="w-3.5 h-3.5 text-amber-600" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-rose-600" />
                          )}
                          <span>
                            {isCorrect ? 'Correta' : isBlank ? 'Em branco' : 'Incorreta'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-500">Gab: {official}</span>
                        </div>
                        {ans.feedback && (
                          <p className="text-[11px] text-amber-700 mt-0.5">{ans.feedback}</p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      {OPTIONS.map((opt) => {
                        const isSelected = ans.selected === opt;
                        let style =
                          'bg-white border-slate-300 text-slate-700 hover:border-indigo-400';
                        if (isSelected && opt === official) {
                          style = 'bg-emerald-600 border-emerald-600 text-white font-bold';
                        } else if (isSelected && opt !== official) {
                          style = 'bg-rose-600 border-rose-600 text-white font-bold';
                        }
                        return (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => handleOverrideObjective(idx, opt)}
                            className={`w-8 h-8 rounded-lg text-xs border transition-colors ${style}`}
                          >
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Ação Final */}
        <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={scannedAnswers.length === 0 || isSaving}
            onClick={handleSave}
            className="flex-1 py-3 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
          >
            <Save className="w-4 h-4" />
            <span>{isSaving ? 'Salvando...' : 'Salvar Nota'}</span>
          </button>

          {savedSuccess && (
            <button
              type="button"
              onClick={startCamera}
              className="py-3 px-5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
            >
              <Video className="w-4 h-4" />
              <span>Próximo Aluno</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
