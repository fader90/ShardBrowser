import {
  BulkActionsBar,
  ImportProfilesButton,
  FromTemplateButton,
  NewProfileButton,
  ProfileFilterBar,
  WorkspaceTransfer,
} from "../../features/manage-profiles";

export function ProfileToolbar() {
  return (
    <div className="flex items-center flex-none gap-2">
      <BulkActionsBar />
      <ProfileFilterBar />
      <WorkspaceTransfer />
      <ImportProfilesButton />
      <FromTemplateButton />
      <NewProfileButton />
    </div>
  );
}
