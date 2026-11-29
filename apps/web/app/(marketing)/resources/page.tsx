import { PageHeader } from '@/app/components/ui/ambient';

export const metadata = {
  title: 'Resources',
  description: 'Practical guides for jobseekers and employers on Joblify.',
};

export default function ResourcesPage() {
  return (
    <main>
      <PageHeader
        eyebrow="Guides"
        title="Resources"
        subtitle="Short, practical guides for getting the most out of Joblify."
        width="max-w-3xl"
      />
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
        <section className="mt-0">
          <h2 className="text-xl font-semibold text-fg">For jobseekers</h2>
          <ul className="mt-2 list-disc pl-5 text-fg-muted">
            <li>
              Upload a focused résumé — we parse it to autofill applications and score every job for
              you.
            </li>
            <li>Keep your headline and skills sharp; they&apos;re what recruiters see first.</li>
            <li>Save a search to get matching new roles in your daily digest.</li>
          </ul>
        </section>

        <section className="mt-8">
          <h2 className="text-xl font-semibold text-fg">For employers</h2>
          <ul className="mt-2 list-disc pl-5 text-fg-muted">
            <li>
              Write a clear title and detailed description — AI extracts the required skills on
              save.
            </li>
            <li>
              Move applicants through the pipeline and keep team notes per candidate (the candidate
              can request a copy).
            </li>
            <li>Add a logo and company details so your posts stand out in search.</li>
          </ul>
        </section>
      </div>
    </main>
  );
}
