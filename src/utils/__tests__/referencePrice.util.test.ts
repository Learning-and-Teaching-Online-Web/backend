import { describe, expect, it } from 'vitest';
import {
  REFERENCE_PRICE_GROUPS,
  gradeLevelToReferenceGroup,
  parsePriceRangeK
} from '../referencePrice.util';

describe('referencePrice.util (BE-ADV-02)', () => {
  describe('gradeLevelToReferenceGroup', () => {
    it('Test Case 2: grade_10 -> "LỚP 9, 10, 11, 12"', () => {
      expect(gradeLevelToReferenceGroup('grade_10')).toBe('LỚP 9, 10, 11, 12');
    });

    it('ánh xạ đúng biên của từng nhóm', () => {
      expect(gradeLevelToReferenceGroup('grade_1')).toBe('LỚP 1, 2, 3, 4');
      expect(gradeLevelToReferenceGroup('grade_4')).toBe('LỚP 1, 2, 3, 4');
      expect(gradeLevelToReferenceGroup('grade_5')).toBe('LỚP 5, 6, 7, 8');
      expect(gradeLevelToReferenceGroup('grade_8')).toBe('LỚP 5, 6, 7, 8');
      expect(gradeLevelToReferenceGroup('grade_9')).toBe('LỚP 9, 10, 11, 12');
      expect(gradeLevelToReferenceGroup('grade_12')).toBe('LỚP 9, 10, 11, 12');
    });

    it('nhận cả "lớp 6", "6" và số 6', () => {
      expect(gradeLevelToReferenceGroup('lớp 6')).toBe('LỚP 5, 6, 7, 8');
      expect(gradeLevelToReferenceGroup('6')).toBe('LỚP 5, 6, 7, 8');
      expect(gradeLevelToReferenceGroup(6)).toBe('LỚP 5, 6, 7, 8');
    });

    it('giá trị ngoài 1–12 hoặc không nhận diện được -> null', () => {
      expect(gradeLevelToReferenceGroup('grade_0')).toBeNull();
      expect(gradeLevelToReferenceGroup('grade_13')).toBeNull();
      expect(gradeLevelToReferenceGroup('đại học')).toBeNull();
      expect(gradeLevelToReferenceGroup('')).toBeNull();
      expect(gradeLevelToReferenceGroup(null)).toBeNull();
      expect(gradeLevelToReferenceGroup(undefined)).toBeNull();
      expect(gradeLevelToReferenceGroup(10.5)).toBeNull();
    });

    it('chỉ trả về các nhóm có trong bảng giá', () => {
      for (let grade = 1; grade <= 12; grade += 1) {
        const group = gradeLevelToReferenceGroup(`grade_${grade}`);
        expect(group).not.toBeNull();
        expect(REFERENCE_PRICE_GROUPS).toContain(group);
      }
    });
  });

  describe('parsePriceRangeK', () => {
    it('Test Case 1: "600 - 700" -> { min: 600000, max: 700000 }', () => {
      expect(parsePriceRangeK('600 - 700')).toEqual({ min: 600000, max: 700000 });
      expect(parsePriceRangeK('1100 - 1300')).toEqual({ min: 1100000, max: 1300000 });
    });

    it('chấp nhận không có dấu cách, gạch dài, số thập phân và một số đơn lẻ', () => {
      expect(parsePriceRangeK('900-1000')).toEqual({ min: 900000, max: 1000000 });
      expect(parsePriceRangeK('1500 – 1800')).toEqual({ min: 1500000, max: 1800000 });
      expect(parsePriceRangeK('1.5 - 2')).toEqual({ min: 1500, max: 2000 });
      expect(parsePriceRangeK(' 800 ')).toEqual({ min: 800000, max: 800000 });
    });

    it('min > max -> tự đảo lại', () => {
      expect(parsePriceRangeK('700 - 600')).toEqual({ min: 600000, max: 700000 });
    });

    it('Test Case 2: chuỗi sai định dạng -> null, không bao giờ NaN', () => {
      for (const bad of ['', '   ', 'abc', '600 -', '- 700', 'a - b', '600 - 700 - 800', '-600', '600k - 700k', '600 ~ 700']) {
        expect(parsePriceRangeK(bad)).toBeNull();
      }
      expect(parsePriceRangeK(null)).toBeNull();
      expect(parsePriceRangeK(undefined)).toBeNull();
      expect(parsePriceRangeK(600 as unknown as string)).toBeNull();
    });
  });
});
