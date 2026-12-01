import PhotobooksManager from '@/components/photobook/PhotobooksManager';

/** Job and global list render the same operational controls and cached records. */
export default function MockupTrack({ jobId }: { jobId: string }) {
  return <PhotobooksManager key={jobId} jobId={jobId} />;
}
