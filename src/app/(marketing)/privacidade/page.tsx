import type { Metadata } from "next";
import { MarketingFooter } from "@/components/MarketingFooter";

export const metadata: Metadata = {
  title: "Política de Privacidade — ReadingFlow",
};

export default function PrivacyPage() {
  return (
    <>
      <article className="mx-auto max-w-3xl px-6 pt-24 pb-16 sm:px-10">
        <p className="editorial-kicker">
          LGPD · Lei nº 13.709/2018 · Atualizado em 29/11/2026
        </p>
        <h1 className="mt-2 font-serif text-3xl font-semibold text-[var(--rf-text-heading)]">
          Política de Privacidade
        </h1>
        <div className="prose-reading mt-6 space-y-6 text-sm leading-relaxed text-[var(--rf-text-secondary)]">
          <section>
            <h2 className="font-serif text-xl font-semibold text-[var(--rf-text-heading)]">
              1. Privacidade máxima por padrão (uso privado entre convidados)
            </h2>
            <p className="mt-1.5">
              O ReadingFlow é uma biblioteca pessoal de acesso restrito a
              convidados autorizados via <strong>Cloudflare Access</strong>.
              Toda conta nasce 100% privada: não há perfil público, feed social,
              anúncios nem compartilhamento do seu histórico de leitura com
              terceiros.
            </p>
          </section>

          <section>
            <h2 className="font-serif text-xl font-semibold text-[var(--rf-text-heading)]">
              2. Dados tratados e finalidade
            </h2>
            <ul className="mt-2 list-disc space-y-1.5 pl-5">
              <li>
                <strong className="text-[var(--rf-text-primary)]">
                  Conta e acesso:
                </strong>{" "}
                e-mail autorizado pelo Cloudflare Access, nome de exibição e
                preferências de idioma, fuso horário, moeda e tema visual.
              </li>
              <li>
                <strong className="text-[var(--rf-text-primary)]">
                  Acervo e leitura:
                </strong>{" "}
                obras, edições, exemplares, leituras, progresso, avaliações,
                metas, lista de desejos, anotações pessoais e capas enviadas
                (normalizadas em WebP ≤ 100 KB).
              </li>
              <li>
                <strong className="text-[var(--rf-text-primary)]">
                  Logs técnicos de segurança:
                </strong>{" "}
                eventos de autenticação retidos por até <strong>90 dias</strong>
                , sempre sanitizados — sem senhas, sem tokens JWT e sem e-mails
                em claro (apenas identificadores em hash e IP truncado em{" "}
                <code>/24</code> no IPv4 ou <code>/64</code> no IPv6).
              </li>
            </ul>
          </section>

          <section>
            <h2 className="font-serif text-xl font-semibold text-[var(--rf-text-heading)]">
              3. Cookies estritamente necessários
            </h2>
            <p className="mt-1.5">
              Não utilizamos cookies de publicidade nem rastreadores de
              terceiros. Apenas cookies técnicos essenciais são empregados:
            </p>
            <ul className="mt-2 list-disc space-y-1.5 pl-5">
              <li>
                <code>CF_Authorization</code> (Cloudflare Access): mantém a
                identidade autenticada na borda da Cloudflare.
              </li>
              <li>
                <code>rf_session_id</code> (<code>HttpOnly</code>,{" "}
                <code>SameSite=Lax</code>, <code>Secure</code>, validade de 4
                horas): identifica sua sessão no aplicativo; no banco de dados é
                armazenado apenas o hash HMAC-SHA256 irreversível.
              </li>
              <li>
                <code>rf_theme</code>, <code>rf_density</code>,{" "}
                <code>rf_motion</code> e <code>rf_fx</code>: guardam suas
                preferências de aparência para evitar troca brusca de tema ao
                carregar a página.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="font-serif text-xl font-semibold text-[var(--rf-text-heading)]">
              4. Infraestrutura, transferência internacional e fontes externas
            </h2>
            <p className="mt-1.5">
              A aplicação roda em <strong>Cloudflare Workers</strong> com
              persistência em <strong>Cloudflare D1</strong> (SQLite gerenciado)
              localizado na região <strong>ENAM (EUA)</strong>, configurando
              transferência internacional de dados conforme o art. 33 da LGPD,
              com tráfego cifrado em trânsito (TLS/HSTS) e isolamento por conta.
            </p>
            <p className="mt-2">
              Quando você pesquisa um livro ou busca capas, o servidor consulta
              fontes bibliográficas externas — <strong>BrasilAPI (CBL)</strong>,{" "}
              <strong>Google Books</strong>, <strong>Open Library</strong> e{" "}
              <strong>Hardcover</strong> — enviando exclusivamente título, autor
              ou ISBN, sem incluir seu e-mail ou dados pessoais. Caso a
              contingência de senha local venha a ser reativada no futuro, a
              verificação de senhas vazadas utiliza apenas prefixo SHA-1 anônimo
              (k-anonymity) na API <em>Have I Been Pwned</em>.
            </p>
          </section>

          <section>
            <h2 className="font-serif text-xl font-semibold text-[var(--rf-text-heading)]">
              5. Direitos do titular (Art. 18 da LGPD) e retenção
            </h2>
            <p className="mt-1.5">
              Em <strong>Configurações</strong>, você pode exercer diretamente a
              portabilidade (exportação integral em JSON reimportável e planilha
              CSV neutralizada) e a eliminação definitiva da conta. Ao confirmar
              a exclusão, todas as tabelas vinculadas à sua conta — incluindo
              capas enviadas e sessões — são removidas imediatamente em lote
              atômico no D1. Eventuais pontos internos de restauração da
              plataforma (<strong>Cloudflare D1 Time Travel</strong>) expiram
              automaticamente em até <strong>7 dias</strong> no plano atual.
            </p>
          </section>
        </div>
      </article>
      <MarketingFooter />
    </>
  );
}
