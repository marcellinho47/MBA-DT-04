import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { QueueModule } from './queue/queue.module';
import { VideosModule } from './videos/videos.module';
import {
  rootConfigModuleOptions,
  rootTypeOrmModuleOptions,
} from './config/root-modules.options';

@Module({
  imports: [
    ConfigModule.forRoot(rootConfigModuleOptions),
    TypeOrmModule.forRootAsync(rootTypeOrmModuleOptions),
    AuthModule,
    QueueModule,
    VideosModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
