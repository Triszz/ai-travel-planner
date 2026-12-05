import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PlacesModule } from './places/places.module.js';
import { PlansModule } from './plans/plans.module.js';

@Module({
  imports: [PlansModule, PlacesModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
