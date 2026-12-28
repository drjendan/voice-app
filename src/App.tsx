import type { ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { ProtectedRoute } from "./auth/ProtectedRoute";
import { useAuth } from "./auth/AuthProvider";
import { accessFor } from "./auth/roles";
import { DashboardPage } from "./pages/DashboardPage";
import { ArtistsPage } from "./pages/ArtistsPage";
import { VoiceLibraryPage } from "./pages/VoiceLibraryPage";
import { ArtistVoiceProfilePage } from "./pages/ArtistVoiceProfilePage";
import { PilotReviewPage } from "./pages/PilotReviewPage";
import { RestorationStudioPage } from "./pages/RestorationStudioPage";
import { RestorationExperimentPage } from "./pages/RestorationExperimentPage";
import { LivePerformancePage } from "./pages/LivePerformancePage";
import { SecurityAuditPage } from "./pages/SecurityAuditPage";
import { AccessNotice } from "./auth/Authentication";
import { SecuritySetupPage } from "./pages/SecuritySetupPage";
import { OrganizationSetupPage } from "./pages/OrganizationSetupPage";
import { ArtistEnrollmentPage } from "./pages/ArtistEnrollmentPage";
import { AuthorizationPage } from "./pages/AuthorizationPage";
import { SecureUploadPage } from "./pages/SecureUploadPage";

function GuardedPage({ path, children }: { path: string; children: ReactNode }) {
  const { roles, aal, platformAdmin, signOut } = useAuth();
  const decision = accessFor(path, roles, aal, platformAdmin);
  if (decision === "needs_mfa") return <Navigate to="/login" replace state={{ reason: "mfa" }} />;
  if (decision === "needs_role") {
    return <AccessNotice kind="denied" onExit={signOut} dashboard/>;
  }
  return <AppShell>{children}</AppShell>;
}

function guarded(path: string, page: ReactNode) {
  return <Route path={path} element={<GuardedPage path={path}>{page}</GuardedPage>} />;
}

export default function App() {
  return (
    <ProtectedRoute>
      <Routes>
        {guarded("/", <DashboardPage />)}
        {guarded("/organizations", <OrganizationSetupPage />)}
        {guarded("/artists", <ArtistsPage />)}
        {guarded("/artist-enrollment", <ArtistEnrollmentPage />)}
        {guarded("/authorizations", <AuthorizationPage />)}
        {guarded("/secure-upload", <SecureUploadPage />)}
        {guarded("/voice-library", <VoiceLibraryPage />)}
        {guarded("/voice-profiles", <ArtistVoiceProfilePage />)}
        {guarded("/restoration-experiments", <RestorationExperimentPage />)}
        {(import.meta.env.DEV || import.meta.env.VITE_SECURITY_PHASE==="pilot") && guarded("/pilot-review", <PilotReviewPage />)}
        {guarded("/restoration-studio", <RestorationStudioPage />)}
        {guarded("/live-performance", <LivePerformancePage />)}
        <Route path="/security-setup" element={<Navigate to="/account/security" replace />} />
        {guarded("/account/security", <SecuritySetupPage />)}
        {guarded("/security-audit", <SecurityAuditPage />)}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </ProtectedRoute>
  );
}
