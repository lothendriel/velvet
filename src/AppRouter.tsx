import { BrowserRouter, Route, Routes } from "react-router-dom";
import { ScrollToTop } from "./components/ScrollToTop";
import { VelvetLayout } from "./components/VelvetLayout";

import Index from "./pages/Index";
import { NIP19Page } from "./pages/NIP19Page";
import { CreatorDirectoryPage } from "./pages/CreatorDirectoryPage";
import { SettingsPage } from "./pages/SettingsPage";
import GuidelinesPage from "./pages/GuidelinesPage";
import { ModerationPage } from "./pages/ModerationPage";
import { MessagesPage } from "./pages/MessagesPage";
import NotFound from "./pages/NotFound";

export function AppRouter() {
  return (
    <BrowserRouter>
      <ScrollToTop />
      <Routes>
        {/* Every page renders inside VelvetLayout so the top bar appears everywhere. */}
        <Route element={<VelvetLayout />}>
          <Route path="/" element={<Index />} />
          <Route path="/creators" element={<CreatorDirectoryPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/guidelines" element={<GuidelinesPage />} />
          <Route path="/moderation" element={<ModerationPage />} />
          <Route path="/messages" element={<MessagesPage />} />
          {/* NIP-19 route for npub1, note1, naddr1, nevent1, nprofile1 */}
          <Route path="/:nip19" element={<NIP19Page />} />
          {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
export default AppRouter;