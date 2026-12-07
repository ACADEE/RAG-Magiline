import React from 'react';
import {
  ArrowRight,
  BookOpen,
  FileSearch,
  Image as ImageIcon,
  Loader2,
  ShieldCheck,
} from 'lucide-react';

interface HomePageProps {
  isAuthenticated: boolean;
  userEmail?: string | null;
  documentCount: number;
  signingIn: boolean;
  authError: string | null;
  onSignIn: () => Promise<void>;
  onEnterWorkspace: () => void;
}

export function HomePage({
  isAuthenticated,
  userEmail,
  documentCount,
  signingIn,
  authError,
  onSignIn,
  onEnterWorkspace,
}: HomePageProps) {
  return (
    <main className="flex-1 min-h-0 overflow-y-auto bg-slate-50">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14 space-y-12">
        {/* Hero Split */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          <div className="lg:col-span-7 flex flex-col justify-center space-y-5">
            <p className="text-xs font-medium text-blue-800 tracking-wide">
              Assistant technique SAV · Piscines domestiques
            </p>
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-950 text-balance leading-tight">
              Interrogez vos notices PDF et schémas techniques avec vérification à la source
            </h1>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed max-w-2xl">
              SAV Magiline : RAG sans ingestion permet de déposer vos manuels d’installation,
              guides de dépannage et schémas hydrauliques ou électriques au format PDF, puis
              d’obtenir des diagnostics SAV précis, sourcés et illustrés page par page.
            </p>

            {authError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800 max-w-xl">
                {authError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-4 pt-1">
              {isAuthenticated ? (
                <button
                  type="button"
                  onClick={onEnterWorkspace}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
                >
                  <span>
                    {documentCount > 0
                      ? `Accéder à mes documents (${documentCount})`
                      : 'Importer un premier PDF'}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void onSignIn()}
                  disabled={signingIn}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {signingIn && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{signingIn ? 'Connexion en cours...' : 'Se connecter avec Google'}</span>
                </button>
              )}

              {isAuthenticated && userEmail && (
                <span className="text-xs text-slate-500">
                  Connecté en tant que <strong className="font-medium text-slate-700">{userEmail}</strong>
                </span>
              )}
            </div>
          </div>

          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between space-y-6">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-900">
                Fonctionnement en 3 étapes
              </h2>
              <p className="text-xs text-slate-500">
                Traitement isolé et vérifiable de chaque document envoyé
              </p>
            </div>

            <ol className="space-y-5 text-sm">
              <li className="flex items-start gap-3">
                <span className="font-mono text-xs font-medium text-blue-700 mt-0.5 tabular-nums">
                  01.
                </span>
                <div>
                  <p className="font-semibold text-slate-900">Dépôt des PDF techniques</p>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    Ajoutez un ou plusieurs manuels PDF jusqu’à 20 Mo et 200 pages par fichier.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3">
                <span className="font-mono text-xs font-medium text-blue-700 mt-0.5 tabular-nums">
                  02.
                </span>
                <div>
                  <p className="font-semibold text-slate-900">
                    Indexation texte, images et schémas
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    Chaque page contenant un schéma, graphique ou organigramme est analysée par
                    Gemini Vision et vectorisée dans votre base RAG dédiée.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3">
                <span className="font-mono text-xs font-medium text-blue-700 mt-0.5 tabular-nums">
                  03.
                </span>
                <div>
                  <p className="font-semibold text-slate-900">
                    Réponse SAV avec citations et figures
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    Le chatbot synthétise les passages exacts, affiche les schémas pertinents et
                    ouvre la page source dans le lecteur intégré.
                  </p>
                </div>
              </li>
            </ol>

            <div className="pt-4 border-t border-slate-100 text-xs text-slate-500 flex items-center justify-between gap-2 tabular-nums">
              <span>20 Mo / 200 pages max par PDF</span>
              <span aria-hidden="true">·</span>
              <span>Clé API gérée côté serveur</span>
            </div>
          </div>
        </section>

        {/* Capabilities Grid */}
        <section className="pt-8 border-t border-slate-200 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
            <h2 className="text-lg font-bold tracking-tight text-slate-900">
              Capacités principales de l’application
            </h2>
            <p className="text-xs text-slate-500">
              Conçu pour le diagnostic terrain et la consultation rapide de documentation SAV
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                <ImageIcon className="w-4 h-4 text-blue-700 shrink-0" />
                <span>01 · Analyse multimodale texte et schémas</span>
              </div>
              <h3 className="text-sm font-semibold text-slate-900">
                Lecture des schémas hydrauliques, coffrets électriques et courbes
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Les pages comportant des illustrations, schémas de câblage ou tableaux visuels sont
                extraites et décrites automatiquement, puis restituées en image directement sous la
                réponse texte avec agrandissement en plein écran.
              </p>
            </div>

            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                <FileSearch className="w-4 h-4 text-blue-700 shrink-0" />
                <span>02 · Multi-documents pilotable</span>
              </div>
              <h3 className="text-sm font-semibold text-slate-900">
                Sélection dynamique et gestion des envois
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Activez ou excluez n’importe quel document prêt pour le chatbot, consultez vos
                fichiers envoyés dans l’onglet Document et supprimez-les à tout moment.
              </p>
            </div>

            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                <BookOpen className="w-4 h-4 text-blue-700 shrink-0" />
                <span>03 · Vérification côte à côte</span>
              </div>
              <h3 className="text-sm font-semibold text-slate-900">
                Lecteur PDF synchronisé sur la page citée
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Chaque citation cliquable [n] bascule sur le bon document, affiche l’extrait exact
                retenu et positionne le lecteur PDF sur la page correspondante.
              </p>
            </div>

            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                <ShieldCheck className="w-4 h-4 text-blue-700 shrink-0" />
                <span>04 · Isolation par compte & sécurité</span>
              </div>
              <h3 className="text-sm font-semibold text-slate-900">
                Espace personnel protégé par authentification Google
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Vos PDF, aperçus visuels et fils de conversation restent strictement rattachés à
                votre compte Google. La clé API Gemini est conservée exclusivement côté serveur dans
                les secrets de l’environnement.
              </p>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
