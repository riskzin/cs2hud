import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ControlPage } from '@/pages/ControlPage';
import { HudPage } from '@/pages/HudPage';
import {
  IntermissionPage,
  LowerThirdPage,
  RadarPage,
  ScoreboardPage,
  StartingSoonPage,
} from '@/pages/ProductionPages';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Navigate to="/hud" replace />} />
        <Route path="/hud" element={<HudPage />} />
        <Route path="/control" element={<ControlPage />} />
        <Route path="/scoreboard" element={<ScoreboardPage />} />
        <Route path="/intermission" element={<IntermissionPage />} />
        <Route path="/starting-soon" element={<StartingSoonPage />} />
        <Route path="/lower-third" element={<LowerThirdPage />} />
        <Route path="/radar" element={<RadarPage />} />
        <Route path="*" element={<Navigate to="/hud" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
