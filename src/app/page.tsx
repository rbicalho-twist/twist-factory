import { Board } from '@/components/board'
import { Container } from '@/components/container'
import { NewIssueDialog } from '@/components/new-issue-dialog'

const HomePage = () => {
  return (
    <Container className="mt-5 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Board</h2>
        <NewIssueDialog />
      </div>
      <Board />
    </Container>
  )
}

export default HomePage
