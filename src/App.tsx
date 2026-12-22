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
import { RestorationStudioPage } from "./pages/RestorationStudioPage";
import { RestorationExperimentPage } from "./pages/RestorationExperimentPage";
import { LivePerformancePage } from "./pages/LivePerformancePage";
import { SecurityAuditPage } from "./pages/SecurityAuditPage";
import { LoginPage } from "./pages/LoginPage";
import { SecuritySetupPage } from "./pages/SecuritySetupPage";
import { OrganizationSetupPage } from "./pages/OrganizationSetupPage";
import { ArtistEnrollmentPage } from "./pages/ArtistEnrollmentPage";
import { AuthorizationPage } from "./pages/AuthorizationPage";
import { SecureUploadPage } from "./pages/SecureUploadPage";

function GuardedPage({ path, children }: { path: string; children: ReactNode }) {
  const { roles, aal, platformAdmin, needsPassword } = useAuth();
  if (path === "/" && (needsPassword || (!platformAdmin && !roles.length))) return <Navigate to="/security-setup" replace />;
  const decision = accessFor(path, roles, aal, platformAdmin);
  if (decision === "needs_mfa") return <Navigate to="/security-setup" replace state={{ reason: "mfa" }} />;
  if (decision === "needs_role") {
    return <div className="panel"><h3>Access restricted</h3><p className="muted">Your account has no role that permits this page. Access is granted by invitation from an organization owner.</p></div>;
  }
  return <>{children}</>;
}

function guarded(path: string, page: ReactNode) {
  return <Route path={path} element={<GuardedPage path={path}>{page}</GuardedPage>} />;
}

function SecureApp() {
  return (
    <ProtectedRoute>
      <AppShell>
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
          {guarded("/restoration-studio", <RestorationStudioPage />)}
          {guarded("/live-performance", <LivePerformancePage />)}
          {guarded("/security-setup", <SecuritySetupPage />)}
          {guarded("/security-audit", <SecurityAuditPage />)}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AppShell>
    </ProtectedRoute>
  );
}
export default function App() {
  return <Routes>
    <Route path="/login" element={<LoginPage />} />
    <Route path="*" element={<SecureApp />} />
  </Routes>;
}
