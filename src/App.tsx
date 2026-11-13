import { BASELINE } from './baseline';

/** Discovery-stage shell only. The planner UI is built in later stages. */
export function App() {
  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 32, background: '#F4F0E7', color: '#202825', minHeight: '100vh' }}>
      <h1>Jelly Timeline</h1>
      <p data-testid="baseline-status">Baseline scaffold: {BASELINE.stage}. No planner features yet.</p>
    </main>
  );
}
