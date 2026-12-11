import {describe,it,expect} from 'vitest';
import {paddleCropConfig,paddleSelectedWordConfig,paddlePageConfig} from './paddlePageConfig';
describe('explicit selected word mode',()=>{
 it('CF: reuses pinned recognizer, orientation and vocabulary unchanged',()=>{expect(paddleSelectedWordConfig.models).toEqual(paddleCropConfig.models);expect(paddleSelectedWordConfig.vocabulary).toEqual(paddleCropConfig.vocabulary);expect(paddleSelectedWordConfig.pipeline.recognizer).toEqual(paddleCropConfig.pipeline.recognizer);});
 it('GF: only explicit word worker changes localization; standard page and area modes unchanged',()=>{expect(paddleSelectedWordConfig.pipeline.selectedWordCrop).toBe(true);expect(paddleCropConfig.pipeline).not.toHaveProperty('selectedWordCrop');expect(paddlePageConfig.pipeline).not.toHaveProperty('selectedWordCrop');expect(paddleSelectedWordConfig.pipeline.limits).toEqual(paddleCropConfig.pipeline.limits);});
});
