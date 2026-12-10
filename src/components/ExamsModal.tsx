import { useState } from 'react';
import { Trash2, X } from 'lucide-react';
import type { Exam } from '../types';

interface ExamsModalProps {
  isOpen: boolean;
  exams: Exam[];
  activeExamId: string;
  onSelectExam: (examId: string) => void;
  onDeleteExam: (examId: string) => void;
  onImportTransferCode: (rawInput: string) => boolean;
  onClose: () => void;
}

export function ExamsModal({
  isOpen,
  exams,
  activeExamId,
  onSelectExam,
  onDeleteExam,
  onImportTransferCode,
  onClose,
}: ExamsModalProps) {
  const [transferInput, setTransferInput] = useState('');
  const [importError, setImportError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleImportSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setImportError(null);
    const ok = onImportTransferCode(transferInput);
    if (ok) {
      setTransferInput('');
      onClose();
    } else {
      setImportError('Código ou link inválido. Copie o código em "Abrir no Celular" e tente novamente.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-xl max-w-lg w-full p-5 border border-slate-200 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h2 className="text-base font-bold text-slate-900">Minhas Provas</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela"
            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Importar prova de outro endereço (ex: AI Studio -> Vercel) */}
        <form
          onSubmit={handleImportSubmit}
          className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2"
        >
          <label
            htmlFor="import-transfer-code"
            className="block text-xs font-semibold text-slate-700"
          >
            Trazer prova de outro endereço (cole o código ou link):
          </label>
          <div className="flex gap-2">
            <input
              id="import-transfer-code"
              type="text"
              value={transferInput}
              onChange={(e) => {
                setTransferInput(e.target.value);
                setImportError(null);
              }}
              placeholder="FLASHPROVA:..."
              className="flex-1 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono focus:ring-2 focus:ring-indigo-500 outline-none"
            />
            <button
              type="submit"
              className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold whitespace-nowrap transition-colors"
            >
              Importar
            </button>
          </div>
          {importError && <p className="text-xs text-rose-700">{importError}</p>}
        </form>

        <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto pr-1">
          {exams.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-8">
              Nenhuma prova salva ainda.
            </p>
          ) : (
            exams.map((ex) => {
              const isActive = ex.id === activeExamId;
              const openCount = ex.questions.filter((q) => q.type === 'open').length;
              return (
                <div
                  key={ex.id}
                  className={`py-3 flex items-center justify-between gap-3 ${
                    isActive ? 'bg-indigo-50/50 -mx-2 px-2 rounded-lg' : ''
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectExam(ex.id);
                      onClose();
                    }}
                    className="text-left flex-1 min-w-0"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-900 truncate">
                        {ex.title}
                      </span>
                      <span className="text-xs font-mono text-indigo-700 shrink-0">
                        {ex.id}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5 truncate">
                      {ex.subject} · {ex.studentClass} · {ex.questions.length} questões
                      {openCount > 0 ? ` (${openCount} abertas)` : ''}
                    </p>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectExam(ex.id);
                        onClose();
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                        isActive
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-indigo-600 hover:text-white'
                      }`}
                    >
                      {isActive ? 'Ativa' : 'Abrir'}
                    </button>

                    {exams.length > 1 && (
                      <button
                        type="button"
                        onClick={() => onDeleteExam(ex.id)}
                        title="Excluir prova"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
