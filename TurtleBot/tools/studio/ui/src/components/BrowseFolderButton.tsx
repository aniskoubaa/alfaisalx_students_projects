import { FolderOpen } from 'lucide-react';
import { api } from '../api';
import { useAsyncAction } from '../lib/useAsync';
import { report } from '../state/actions';
import { Button } from './ui';

/** Opens this computer's own "choose a folder" window and hands back the chosen path. */
export function BrowseFolderButton({
  start,
  onPick,
}: {
  start: string;
  onPick: (path: string) => void;
}) {
  const browse = useAsyncAction(async () => {
    const r = await report(await api().browseFolder(start.trim()), 'Browse');
    if (r.ok && r.path) onPick(r.path);
  });
  return (
    <Button
      type="button"
      icon={<FolderOpen size={16} aria-hidden="true" />}
      loading={browse.pending}
      onClick={() => void browse.run()}
    >
      Browse
    </Button>
  );
}
