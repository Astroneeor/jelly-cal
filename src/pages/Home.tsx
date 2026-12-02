/** Public homepage for signed-out visitors (also what Google's verification reviewers see). */
import { Mascot } from '../design/Mascot';
import { ICal, IJelly, IPin, ILock, ISparkle } from '../design/icons';
import { linkProps } from '../app/router';
import { PublicFooter, PublicHeader } from './PublicChrome';

function PreviewCard() {
  // A small, static picture of the app built from the real jelly material.
  const col = (i: number) => ({ left: `calc(${(i / 3) * 100}% + 4px)`, width: `calc(${100 / 3}% - 8px)` });
  return (
    <div className="preview glass" aria-hidden="true">
      <div className="preview-head">
        {['Tue', 'Wed', 'Thu'].map((d, i) => (
          <div key={d} className={i === 0 ? 'on' : ''}><span>{d}</span><b>{i + 1}</b></div>
        ))}
      </div>
      <div className="preview-grid">
        {[0, 1, 2, 3, 4, 5].map((h) => <div key={h} className="preview-hour" style={{ top: h * 44 }} />)}
        <div className="ev hue-sky" style={{ top: 8, height: 40, ...col(0) }}><div className="ev-in"><span className="ev-title">Stand-up</span><span className="ev-time">09:30</span></div></div>
        <div className="jb tall" style={{ top: 58, height: 64, ...col(0), ['--ja' as string]: 'var(--lav-200)', ['--jb' as string]: 'var(--pink-300)' }}><span className="jb-title">Write report</span><span className="jb-dur">90m</span></div>
        <div className="ev hue-mint" style={{ top: 30, height: 70, ...col(1) }}><div className="ev-in"><span className="ev-title">Morning swim</span><span className="ev-time">07:00 – 08:00</span></div></div>
        <div className="jb" style={{ top: 112, height: 30, ...col(1), ['--ja' as string]: 'var(--mint-200)', ['--jb' as string]: 'var(--sky-300)', ['--jk' as string]: 'var(--mint-900)' }}><span className="jb-title">Groceries</span><span className="jb-dur">20m</span></div>
        <div className="ev hue-peach" style={{ top: 150, height: 74, ...col(1) }}><div className="ev-in"><span className="ev-title">Dinner at Nonna’s</span><span className="ev-time">19:00</span></div></div>
        <div className="ev hue-lav" style={{ top: 70, height: 88, ...col(2) }}><div className="ev-in"><span className="ev-title">Pottery class</span><span className="ev-time">18:30 – 20:30</span></div></div>
        <div className="jb" style={{ top: 176, height: 34, ...col(2), ['--ja' as string]: 'var(--peach-200)', ['--jb' as string]: 'var(--pink-300)', ['--jk' as string]: 'var(--peach-900)' }}><span className="jb-title">Read</span><span className="jb-dur">45m</span></div>
        <div className="now-line" style={{ top: 134, left: 0, right: '66%' }} />
      </div>
      <Mascot className="preview-mascot" mood="wink" size={92} />
    </div>
  );
}

export function Home({ signedIn }: { signedIn: boolean }) {
  return (
    <div className="public">
      <PublicHeader signedIn={signedIn} />
      <main id="main" className="home">
        <section className="hero">
          <div className="hero-copy">
            <p className="eyebrow"><ISparkle /> Calendar + flexible tasks</p>
            <h1>Your week, but <span className="squish">squishy</span>.</h1>
            <p className="lead">
              Jellytime puts your Google Calendar and Google Tasks on one soft timeline. Meetings stay where they are.
              Flexible tasks become <strong>jelly blocks</strong> that settle into the free gaps around them, and wobble out of
              the way when plans change.
            </p>
            <div className="hero-cta">
              {signedIn
                ? <a className="btn btn-primary btn-lg" {...linkProps('/app')}>Open my calendar</a>
                : <a className="btn btn-primary btn-lg" {...linkProps('/signin')}>Sign in with Google</a>}
              <a className="btn btn-ghost btn-lg" href="#how">How it works</a>
            </div>
          </div>
          <PreviewCard />
        </section>

        <section id="how" className="how">
          <h2>How it works</h2>
          <div className="cards">
            <article className="card glass hue-sky">
              <span className="card-icon"><ICal /></span>
              <h3>Connect your calendar</h3>
              <p>Sign in with Google, then connect Google Calendar and Tasks. Pick which calendars and task lists to show. Edits sync both ways within seconds.</p>
            </article>
            <article className="card glass hue-lav">
              <span className="card-icon"><IJelly /></span>
              <h3>Tasks turn into jelly</h3>
              <p>Give a task a duration. Dated tasks settle onto their day; undated ones wait in the tray until you drop them on a day. Type “Write report 90m” to add your own.</p>
            </article>
            <article className="card glass hue-peach">
              <span className="card-icon"><IPin /></span>
              <h3>Pin when you are sure</h3>
              <p>Happy with where a jelly block landed? Pin it, and Jellytime creates a real event in the Google calendar you choose.</p>
            </article>
          </div>
        </section>

        <section className="data glass">
          <span className="card-icon hue-mint"><ILock /></span>
          <div>
            <h2>What Jellytime does with your Google data</h2>
            <ul>
              <li><strong>Google Calendar</strong> (read and write): shows the events of the calendars you pick, and saves the changes you make in Jellytime back to them.</li>
              <li><strong>Google Tasks</strong> (read only): shows your tasks as jelly blocks. Jellytime never changes your Google task lists.</li>
              <li>Your Google tokens stay on our server, encrypted. They are never sent to your browser, sold, or used for ads.</li>
              <li>Disconnect Google or delete your account at any time in Settings; your Google data is removed from Jellytime.</li>
            </ul>
            <p className="muted small">
              Jellytime’s use of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements.
              Read the <a {...linkProps('/privacy')}>privacy policy</a> and <a {...linkProps('/terms')}>terms</a>.
            </p>
          </div>
        </section>
      </main>
      <PublicFooter />
    </div>
  );
}
