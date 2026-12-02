/** /privacy and /terms: render the Markdown the infra builder maintains in src/content. */
import { useEffect } from 'react';
import privacy from '../content/privacy.md?raw';
import terms from '../content/terms.md?raw';
import { Markdown } from '../lib/markdown';
import { PublicFooter, PublicHeader } from './PublicChrome';

export function Legal({ which }: { which: 'privacy' | 'terms' }) {
  useEffect(() => { document.title = `${which === 'privacy' ? 'Privacy policy' : 'Terms of service'} · Jellytime`; return () => { document.title = 'Jellytime'; }; }, [which]);
  return (
    <div className="public">
      <PublicHeader signedIn={false} />
      <main id="main" className="legal glass">
        <article className="prose"><Markdown source={which === 'privacy' ? privacy : terms} /></article>
      </main>
      <PublicFooter />
    </div>
  );
}
