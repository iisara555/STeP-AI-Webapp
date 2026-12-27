import type { Variants } from 'motion/react';
import { motion, useAnimation } from 'motion/react';
import type { HTMLAttributes, MouseEvent } from 'react';
import { forwardRef, useCallback, useImperativeHandle, useRef } from 'react';

export interface ShapesIconHandle {
  startAnimation: () => void;
  stopAnimation: () => void;
}

interface ShapesIconProps extends HTMLAttributes<HTMLDivElement> {
  size?: number;
}

// The web's own drawing of Lucide's "shapes" (ผลงาน): the triangle lifts and the circle rolls once.
const LIFT: Variants = {
  normal: { translateY: 0 },
  animate: { translateY: [0, -2, 0], transition: { duration: 0.45, ease: 'easeInOut' } },
};
const ROLL: Variants = {
  normal: { rotate: 0 },
  animate: { rotate: [0, 90, 0], transition: { duration: 0.5, ease: 'easeInOut' } },
};

const ShapesIcon = forwardRef<ShapesIconHandle, ShapesIconProps>(
  ({ onMouseEnter, onMouseLeave, className, size = 28, ...props }, ref) => {
    const controls = useAnimation();
    const isControlledRef = useRef(false);

    useImperativeHandle(ref, () => {
      isControlledRef.current = true;
      return {
        startAnimation: () => controls.start('animate'),
        stopAnimation: () => controls.start('normal'),
      };
    });

    const handleMouseEnter = useCallback(
      (e: MouseEvent<HTMLDivElement>) => {
        if (isControlledRef.current) onMouseEnter?.(e);
        else controls.start('animate');
      },
      [controls, onMouseEnter],
    );

    const handleMouseLeave = useCallback(
      (e: MouseEvent<HTMLDivElement>) => {
        if (isControlledRef.current) onMouseLeave?.(e);
        else controls.start('normal');
      },
      [controls, onMouseLeave],
    );

    return (
      <div className={className} onMouseEnter={handleMouseEnter} onMouseLeave={handleMouseLeave} {...props}>
        <svg
          fill="none"
          height={size}
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          viewBox="0 0 24 24"
          width={size}
          xmlns="http://www.w3.org/2000/svg"
        >
          <motion.path
            animate={controls}
            initial="normal"
            variants={LIFT}
            d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z"
          />
          <rect x="3" y="14" width="7" height="7" rx="1" />
          <motion.g
            animate={controls}
            initial="normal"
            variants={ROLL}
            style={{ transformOrigin: '17.5px 17.5px' }}
          >
            <circle cx="17.5" cy="17.5" r="3.5" />
            <path d="M17.5 14v1.2" />
          </motion.g>
        </svg>
      </div>
    );
  },
);

ShapesIcon.displayName = 'ShapesIcon';

export { ShapesIcon };
