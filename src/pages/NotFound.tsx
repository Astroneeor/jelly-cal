import { StateCard } from '../design/Mascot';
import { linkProps } from '../app/router';
import { PublicFooter, PublicHeader } from './PublicChrome';

export function NotFound() {
  return (
    <div className="public">
      <PublicHeader signedIn={false} />
      <main id="main" className="center-page">
        <StateCard mood="oops" hue="peach" title="This page wobbled away" actions={<a className="btn btn-primary" {...linkProps('/?home')}>Back home</a>}>
          There is nothing at this address.
        </StateCard>
      </main>
      <PublicFooter />
    </div>
  );
}
