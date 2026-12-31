import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AgentModule } from './agent/http/agent.module.js';
import { GroupsModule } from './groups/groups.module.js';
import { ObservabilityModule } from './observability/observability.module.js';
import { PlacesModule } from './places/places.module.js';
import { PlansModule } from './plans/plans.module.js';
import { ProblemReportsModule } from './problem-reports/problem-reports.module.js';
import { ProfileModule } from './profile/profile.module.js';
import { SavedPlacesModule } from './saved-places/saved-places.module.js';
import { CheckInsModule } from './check-ins/check-ins.module.js';
import { PostsModule } from './posts/posts.module.js';
import { CompanionsModule } from './companions/companions.module.js';
import { CandidateWorkflowModule } from './candidate-workflow/candidate-workflow.module.js';
import { ShortlistCollectionModule } from './candidate-workflow/shortlist-collection.module.js';

@Module({
  imports: [
    PlansModule,
    PlacesModule,
    GroupsModule,
    ProfileModule,
    SavedPlacesModule,
    CheckInsModule,
    PostsModule,
    CompanionsModule,
    CandidateWorkflowModule,
    ProblemReportsModule,
    AgentModule,
    ShortlistCollectionModule,
    ObservabilityModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
